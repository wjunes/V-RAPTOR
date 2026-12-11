# V-RAPTOR - escaneo Wi-Fi (fase 14, decision W-D1).
#
# Solo LEE: pide a Windows un escaneo (WlanScan) y lee la lista de BSSID vistos
# (WlanGetNetworkBssList) con la API nativa wlanapi.dll. No se conecta a ninguna red
# ni cambia la configuracion. Las estructuras se leen por desplazamiento (WLAN_BSS_ENTRY
# ocupa 360 bytes, WLAN_INTERFACE_INFO 532) y se interpretan en Node
# (src/services/wifi/capture.js y ie.js), donde estan documentadas y probadas.
# Si Add-Type falla (por ejemplo, una politica bloquea el compilador), cae a
# 'netsh wlan show networks mode=bssid': resultados guardados por Windows, sin dBm ni ancho.
# En modo de lenguaje restringido no corre (New-Object falla), como los demas scripts.
# Se ejecuta via -EncodedCommand, como network-info.ps1.

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$utf8 = New-Object System.Text.UTF8Encoding $false
[Console]::OutputEncoding = $utf8
$OutputEncoding = $utf8

$errors = New-Object System.Collections.ArrayList
$netsh = Join-Path $env:SystemRoot 'System32\netsh.exe'
$out = [ordered]@{ schema = 1; source = 'wlanapi'; interfaces = @(); interfacesText = $null; networksText = $null; errors = $null }

try {
  $out.interfacesText = (& $netsh wlan show interfaces 2>&1 | Out-String)
} catch {
  [void]$errors.Add("netsh: $($_.Exception.Message)")
}

$api = $true
try {
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public class VrBss { public string Ssid { get; set; } public string Bssid { get; set; } public int Phy { get; set; } public int Rssi { get; set; } public int Quality { get; set; } public long FreqKHz { get; set; } public int Cap { get; set; } public string Ies { get; set; } }
public class VrIf { public string Guid { get; set; } public string Description { get; set; } public int State { get; set; } public int ScanCode { get; set; } public int ListCode { get; set; } public VrBss[] Entries { get; set; } }
public static class VrWlan {
  [DllImport("wlanapi.dll")] static extern int WlanOpenHandle(int v, IntPtr r, out int nv, out IntPtr h);
  [DllImport("wlanapi.dll")] static extern int WlanCloseHandle(IntPtr h, IntPtr r);
  [DllImport("wlanapi.dll")] static extern int WlanEnumInterfaces(IntPtr h, IntPtr r, out IntPtr l);
  [DllImport("wlanapi.dll")] static extern int WlanScan(IntPtr h, ref Guid g, IntPtr s, IntPtr ie, IntPtr r);
  [DllImport("wlanapi.dll")] static extern int WlanGetNetworkBssList(IntPtr h, ref Guid g, IntPtr s, int t, bool sec, IntPtr r, out IntPtr l);
  [DllImport("wlanapi.dll")] static extern void WlanFreeMemory(IntPtr p);
  static IntPtr At(IntPtr p, long o) { return new IntPtr(p.ToInt64() + o); }
  public static int Open(out IntPtr h) { int nv; return WlanOpenHandle(2, IntPtr.Zero, out nv, out h); }
  public static void Close(IntPtr h) { WlanCloseHandle(h, IntPtr.Zero); }
  public static VrIf[] Interfaces(IntPtr h) {
    IntPtr l; int c = WlanEnumInterfaces(h, IntPtr.Zero, out l);
    if (c != 0) throw new Exception("WlanEnumInterfaces: " + c);
    try {
      int n = Marshal.ReadInt32(l); VrIf[] r = new VrIf[n];
      for (int i = 0; i < n; i++) {
        IntPtr p = At(l, 8 + i * 532L); byte[] g = new byte[16]; Marshal.Copy(p, g, 0, 16);
        r[i] = new VrIf { Guid = new Guid(g).ToString(), Description = Marshal.PtrToStringUni(At(p, 16)), State = Marshal.ReadInt32(p, 528), Entries = new VrBss[0] };
      }
      return r;
    } finally { WlanFreeMemory(l); }
  }
  public static int Scan(IntPtr h, VrIf f) { Guid g = new Guid(f.Guid); return WlanScan(h, ref g, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero); }
  public static void Read(IntPtr h, VrIf f) {
    Guid g = new Guid(f.Guid); IntPtr l;
    f.ListCode = WlanGetNetworkBssList(h, ref g, IntPtr.Zero, 1, false, IntPtr.Zero, out l);
    if (f.ListCode != 0) return;
    try {
      int n = Marshal.ReadInt32(l, 4); VrBss[] r = new VrBss[n];
      for (int i = 0; i < n; i++) {
        IntPtr e = At(l, 8 + i * 360L);
        int sl = Math.Min(Math.Max(Marshal.ReadInt32(e), 0), 32); byte[] s = new byte[sl]; Marshal.Copy(At(e, 4), s, 0, sl);
        byte[] m = new byte[6]; Marshal.Copy(At(e, 40), m, 0, 6);
        int io = Marshal.ReadInt32(e, 352), isz = Marshal.ReadInt32(e, 356); byte[] ie = new byte[Math.Max(isz, 0)];
        if (isz > 0) Marshal.Copy(At(e, io), ie, 0, isz);
        r[i] = new VrBss { Ssid = Convert.ToBase64String(s), Bssid = BitConverter.ToString(m).Replace('-', ':'), Phy = Marshal.ReadInt32(e, 52), Rssi = Marshal.ReadInt32(e, 56), Quality = Marshal.ReadInt32(e, 60), FreqKHz = (uint)Marshal.ReadInt32(e, 92), Cap = (ushort)Marshal.ReadInt16(e, 88), Ies = Convert.ToBase64String(ie) };
      }
      f.Entries = r;
    } finally { WlanFreeMemory(l); }
  }
}
'@
} catch {
  $api = $false
  [void]$errors.Add("Add-Type: $($_.Exception.Message)")
}

if ($api) {
  $h = [IntPtr]::Zero
  $code = [VrWlan]::Open([ref]$h)
  if ($code -ne 0) {
    [void]$errors.Add("WlanOpenHandle: $code")
  } else {
    try {
      $ifs = @([VrWlan]::Interfaces($h))
      $scanned = $false
      foreach ($f in $ifs) {
        if ($f.State -ne 0) {
          $f.ScanCode = [VrWlan]::Scan($h, $f)
          if ($f.ScanCode -eq 0) { $scanned = $true }
        } else { $f.ScanCode = -1 }
      }
      # Windows exige a los controladores terminar el escaneo en 4 segundos.
      if ($scanned) { Start-Sleep -Seconds 4 }
      foreach ($f in $ifs) { [VrWlan]::Read($h, $f) }
      $out.interfaces = $ifs
    } catch {
      [void]$errors.Add("wlanapi: $($_.Exception.Message)")
    } finally {
      [VrWlan]::Close($h)
    }
  }
} else {
  $out.source = 'netsh'
  try {
    $out.networksText = (& $netsh wlan show networks mode=bssid 2>&1 | Out-String)
  } catch {
    [void]$errors.Add("netsh: $($_.Exception.Message)")
  }
}

$out.errors = @($errors)
$out | ConvertTo-Json -Depth 6 -Compress
