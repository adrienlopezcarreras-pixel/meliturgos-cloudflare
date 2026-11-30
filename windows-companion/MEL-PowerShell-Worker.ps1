[CmdletBinding()]
param(
  [Parameter(Mandatory=$true)]
  [ValidateSet('version','system_info','process_list')]
  [string]$Operation,
  [Parameter(Mandatory=$true)]
  [ValidatePattern('^[a-f0-9]{32}$')]
  [string]$RequestId
)

$ErrorActionPreference = 'Stop'
try {
  [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
  [Console]::ErrorEncoding = New-Object System.Text.UTF8Encoding($false)

  $data = switch ($Operation) {
    'version' {
      @{
        powershell_version = [string]$PSVersionTable.PSVersion
        edition = [string]$PSVersionTable.PSEdition
        clr_version = [string][Environment]::Version
        is_64bit_process = [Environment]::Is64BitProcess
        is_64bit_os = [Environment]::Is64BitOperatingSystem
      }
      break
    }
    'system_info' {
      $os = [Environment]::OSVersion
      @{
        platform = [string]$os.Platform
        version = [string]$os.Version
        service_pack = [string]$os.ServicePack
        is_64bit_os = [Environment]::Is64BitOperatingSystem
        is_64bit_process = [Environment]::Is64BitProcess
        session_id = [Diagnostics.Process]::GetCurrentProcess().SessionId
        interactive = [Environment]::UserInteractive
      }
      break
    }
    'process_list' {
      $items = @(Get-Process -ErrorAction Stop |
        Sort-Object Id |
        Select-Object -First 100 @{Name='name';Expression={$_.ProcessName}},
          @{Name='pid';Expression={$_.Id}},
          @{Name='working_set_bytes';Expression={$_.WorkingSet64}})
      @{ processes = $items; count = $items.Count; truncated = ($items.Count -ge 100) }
      break
    }
  }

  $response = @{ ok = $true; operation = $Operation; request_id = $RequestId; data = $data }
  [Console]::Out.WriteLine(($response | ConvertTo-Json -Depth 6 -Compress))
  exit 0
} catch {
  [Console]::Error.WriteLine('POWERSHELL_WORKER_FAILED:' + $_.Exception.GetType().Name)
  exit 1
}
