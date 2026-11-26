# V-RAPTOR - recoleccion de informacion de red (Windows PowerShell 5.1+).
#
# Solo LEE informacion; no modifica ninguna configuracion.
# Salida: un unico objeto JSON en stdout (UTF-8).
#
# - Consulta las clases CIM de root/StandardCimv2 directamente (no los cmdlets
#   Get-Net*, que cargan un modulo por cmdlet y tardan 5-10 s en total).
# - Los enums se emiten como NUMEROS; su significado se traduce en Node
#   (src/services/network-info/parse.js), donde esta documentado y probado.
# - netsh se captura como texto crudo y tambien se interpreta en Node.
# - Se ejecuta via -EncodedCommand: no depende de la politica de ejecucion ni de
#   que el archivo sea accesible fuera del paquete ASAR.

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$utf8 = New-Object System.Text.UTF8Encoding $false
[Console]::OutputEncoding = $utf8
$OutputEncoding = $utf8

$ns = 'root/StandardCimv2'
$errors = New-Object System.Collections.ArrayList

# Devuelve las instancias por el pipeline. Cada resultado se envuelve en @(...) al
# asignarlo, para que 0 o 1 elementos sigan siendo un arreglo en el JSON.
function Query([string]$Class, [string]$Filter) {
  try {
    if ($Filter) { Get-CimInstance -Namespace $ns -ClassName $Class -Filter $Filter }
    else { Get-CimInstance -Namespace $ns -ClassName $Class }
  } catch {
    [void]$errors.Add("${Class}: $($_.Exception.Message)")
  }
}

$adapters = @(Query 'MSFT_NetAdapter' 'Hidden = FALSE' | ForEach-Object {
  [ordered]@{
    index              = [int]$_.InterfaceIndex
    name               = [string]$_.Name
    description        = [string]$_.InterfaceDescription
    state              = [int]$_.State
    operStatus         = [int]$_.InterfaceOperationalStatus
    mediaConnectState  = [int]$_.MediaConnectState
    currentMac         = [string]@($_.NetworkAddresses)[0]
    permanentMac       = [string]$_.PermanentAddress
    receiveLinkSpeed   = [double]$_.ReceiveLinkSpeed
    transmitLinkSpeed  = [double]$_.TransmitLinkSpeed
    ndisPhysicalMedium = [int]$_.NdisPhysicalMedium
    virtual            = [bool]$_.Virtual
    hardwareInterface  = [bool]$_.HardwareInterface
  }
})

$addresses = @(Query 'MSFT_NetIPAddress' | ForEach-Object {
  [ordered]@{
    index        = [int]$_.InterfaceIndex
    address      = [string]$_.IPAddress
    prefixLength = [int]$_.PrefixLength
    family       = [int]$_.AddressFamily
    state        = [int]$_.AddressState
    prefixOrigin = [int]$_.PrefixOrigin
  }
})

$routes = @(Query 'MSFT_NetRoute' "DestinationPrefix = '0.0.0.0/0' OR DestinationPrefix = '::/0'" | ForEach-Object {
  [ordered]@{
    index       = [int]$_.InterfaceIndex
    family      = [int]$_.AddressFamily
    nextHop     = [string]$_.NextHop
    routeMetric = [int]$_.RouteMetric
  }
})

$ipInterfaces = @(Query 'MSFT_NetIPInterface' | ForEach-Object {
  [ordered]@{
    index           = [int]$_.InterfaceIndex
    family          = [int]$_.AddressFamily
    interfaceMetric = [int]$_.InterfaceMetric
    dhcp            = [int]$_.Dhcp
  }
})

$dns = @(Query 'MSFT_DNSClientServerAddress' | ForEach-Object {
  [ordered]@{
    index   = [int]$_.InterfaceIndex
    family  = [int]$_.AddressFamily
    servers = @($_.ServerAddresses | ForEach-Object { [string]$_ })
  }
})

$profiles = @(Query 'MSFT_NetConnectionProfile' | ForEach-Object {
  [ordered]@{
    index            = [int]$_.InterfaceIndex
    name             = [string]$_.Name
    category         = [int]$_.NetworkCategory
    ipv4Connectivity = [int]$_.IPv4Connectivity
    ipv6Connectivity = [int]$_.IPv6Connectivity
  }
})

# Wi-Fi (NdisPhysicalMedium 9 = Native 802.11): texto crudo de netsh.
$wlanText = $null
if (@($adapters | Where-Object { $_.ndisPhysicalMedium -eq 9 }).Count -gt 0) {
  try {
    $netsh = Join-Path $env:SystemRoot 'System32\netsh.exe'
    $wlanText = (& $netsh wlan show interfaces 2>&1 | Out-String)
  } catch {
    [void]$errors.Add("netsh: $($_.Exception.Message)")
  }
}

[ordered]@{
  schema       = 2
  adapters     = $adapters
  addresses    = $addresses
  routes       = $routes
  ipInterfaces = $ipInterfaces
  dns          = $dns
  profiles     = $profiles
  wlanText     = $wlanText
  errors       = @($errors)
} | ConvertTo-Json -Depth 6 -Compress
