# V-RAPTOR - tabla de vecinos (ARP en IPv4, NDP en IPv6) para el relevamiento (fase 12).
#
# Solo LEE la tabla del sistema; no envia trafico ni modifica nada.
# Salida: un unico objeto JSON en stdout (UTF-8). Los enums se emiten como NUMEROS y se
# traducen en Node (src/services/topology/neighbors.js), donde estan documentados y probados.
# Se ejecuta via -EncodedCommand, como network-info.ps1.

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$utf8 = New-Object System.Text.UTF8Encoding $false
[Console]::OutputEncoding = $utf8
$OutputEncoding = $utf8

$errors = New-Object System.Collections.ArrayList
$neighbors = @()
try {
  $neighbors = @(Get-CimInstance -Namespace 'root/StandardCimv2' -ClassName 'MSFT_NetNeighbor' | ForEach-Object {
    [ordered]@{
      index   = [int]$_.InterfaceIndex
      alias   = [string]$_.InterfaceAlias
      address = [string]$_.IPAddress
      mac     = [string]$_.LinkLayerAddress
      state   = [int]$_.State
      family  = [int]$_.AddressFamily
    }
  })
} catch {
  [void]$errors.Add("MSFT_NetNeighbor: $($_.Exception.Message)")
}

[ordered]@{
  schema    = 1
  neighbors = $neighbors
  errors    = @($errors)
} | ConvertTo-Json -Depth 4 -Compress
