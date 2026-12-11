[CmdletBinding()]
param([string]$AppName,[switch]$FixtureOnly)
$ErrorActionPreference='Stop'
# Exercise the exact deliverable, not a second implementation.
$deliverable=Join-Path $PSScriptRoot '..\..\windows-companion\MEL-Packaged-Local-Launch.ps1'
& $deliverable -AppName $AppName -FixtureOnly:$FixtureOnly
