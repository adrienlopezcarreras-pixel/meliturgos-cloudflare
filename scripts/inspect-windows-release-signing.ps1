[CmdletBinding()]
param(
    [string]$InstalledExe,
    [string]$CandidateEngine,
    [switch]$FixtureOnly
)
$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest

# Read-only owner-local inspection. The result is not signing approval.
# Never export a key, change certificate stores, trust a new publisher,
# install an engine or execute either inspected file.
# A digest is an observation, never an approved signing or release pin.
function Get-ObservedDigest([object]$Record) {
    if ($null -eq $Record -or $null -eq $Record.PSObject.Properties['sha256']) {return $null}
    if ($Record.sha256 -is [string] -and $Record.sha256 -cmatch '^[0-9a-f]{64}
    param([object]$Installed,[object]$Candidate,[object]$LocalCertificate,[bool]$CandidateRequested,[bool]$CertificateReadFailed=$false)
    $state='installed_signature_unverified'
    $publisher=$null
    $candidateState=if ($CandidateRequested) {'not_verified'} else {'not_requested'}
    $keyState='not_checked'
    if ($null -ne $Installed -and $Installed.status -ceq 'Valid' -and
        $Installed.thumbprint -is [string] -and $Installed.thumbprint -cmatch '^[0-9A-F]{40}$') {
        $publisher=$Installed.thumbprint
        $state='installed_publisher_verified'
        if ($CandidateRequested) {
            $candidateState='signature_unverified'
            if ($null -ne $Candidate -and $Candidate.status -ceq 'Valid') {
                $candidateState=if ($Candidate.thumbprint -ceq $publisher) {'same_publisher_verified'} else {'publisher_mismatch'}
            }
        }
        $keyState='matching_certificate_missing'
        if ($CertificateReadFailed) {
            $keyState='certificate_store_unavailable'
        } elseif ($null -ne $LocalCertificate -and $LocalCertificate.thumbprint -ceq $publisher) {
            if ($LocalCertificate.has_private_key -isnot [bool] -or -not $LocalCertificate.has_private_key) {
                $keyState='private_key_not_available'
            } elseif ($LocalCertificate.time_valid -isnot [bool] -or -not $LocalCertificate.time_valid) {
                $keyState='certificate_outside_validity'
            } elseif ($LocalCertificate.code_signing_eku -isnot [bool] -or -not $LocalCertificate.code_signing_eku) {
                $keyState='code_signing_eku_missing'
            } else {
                # HasPrivateKey is not proof that the provider can actually sign.
                $keyState='matching_key_present_not_exercised'
            }
        }
    }
    [pscustomobject]@{
        schema='mel.windows-release-signing-preflight.v1'
        state=$state
        observed_installed_publisher=$publisher
        observed_installed_sha256=(Get-ObservedDigest $Installed)
        observed_candidate_sha256=(Get-ObservedDigest $Candidate)
        candidate_signature=$candidateState
        current_user_signing_key=$keyState
        signing_attempted=$false
        approval_granted=$false
        trust_changed=$false
        installation_attempted=$false
    }
}
function Read-LocalSignature([string]$Path,[string]$Extension) {
    $file=Get-Item -LiteralPath $Path -Force -ErrorAction Stop
    if ($file.PSIsContainer -or $file.Extension -ine $Extension -or
        ($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0 -or
        $file.FullName -notmatch '^[A-Za-z]:\\' -or
        $file.FullName.Substring(2).Contains(':')) { throw 'SIGNING_PREFLIGHT_INVALID_FILE' }
    # Keep a read handle with no write/delete sharing during inspection.
    # Refuse a changed path or byte sequence rather than report a stale digest.
    $stream=[IO.File]::Open($file.FullName,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
    try {
        $before=(Get-FileHash -InputStream $stream -Algorithm SHA256).Hash.ToLowerInvariant()
        $signature=Get-AuthenticodeSignature -LiteralPath $file.FullName
        $stream.Position=0
        $after=(Get-FileHash -InputStream $stream -Algorithm SHA256).Hash.ToLowerInvariant()
        $pathDigest=(Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($before -cnotmatch '^[0-9a-f]{64}
}
function Read-MatchingLocalSigningCertificate([string]$Publisher) {
    if ($Publisher -cnotmatch '^[0-9A-F]{40}$') {return $null}
    # Open an existing store read-only; a provider/access failure is not proof
    # of absence. Do not create a store or import any certificate.
    $store=[Security.Cryptography.X509Certificates.X509Store]::new('My',[Security.Cryptography.X509Certificates.StoreLocation]::CurrentUser)
    $matches=$null
    try {
        $store.Open([Security.Cryptography.X509Certificates.OpenFlags]::ReadOnly -bor [Security.Cryptography.X509Certificates.OpenFlags]::OpenExistingOnly)
        $matches=$store.Certificates.Find([Security.Cryptography.X509Certificates.X509FindType]::FindByThumbprint,$Publisher,$false)
        if ($matches.Count -eq 0) {return $null}
        if ($matches.Count -ne 1) {throw 'SIGNING_PREFLIGHT_CERTIFICATE_AMBIGUOUS'}
        $certificate=$matches[0]
        $now=[DateTime]::UtcNow
        $eku=@($certificate.Extensions | Where-Object {$_.Oid.Value -eq '2.5.29.37'} | ForEach-Object {$_.EnhancedKeyUsages} | ForEach-Object {$_.Value})
        [pscustomobject]@{
            thumbprint=$certificate.Thumbprint.ToUpperInvariant()
            has_private_key=[bool]$certificate.HasPrivateKey
            time_valid=($certificate.NotBefore.ToUniversalTime() -le $now -and $certificate.NotAfter.ToUniversalTime() -ge $now)
            code_signing_eku=('1.3.6.1.5.5.7.3.3' -in $eku)
        }
    } finally {
        if ($null -ne $matches) {foreach ($item in $matches) {$item.Dispose()}}
        $store.Dispose()
    }
}
if ($FixtureOnly) {
    if ($InstalledExe -or $CandidateEngine) {throw 'SIGNING_PREFLIGHT_FIXTURE_CONFLICT'}
    $pin='A'*40
    $installed=[pscustomobject]@{status='Valid';thumbprint=$pin;sha256=('a'*64)}
    $candidate=[pscustomobject]@{status='Valid';thumbprint=$pin;sha256=('b'*64)}
    $cert=[pscustomobject]@{thumbprint=$pin;has_private_key=$true;time_valid=$true;code_signing_eku=$true}
    $result=Get-ReleaseSigningReadiness $installed $candidate $cert $true
    if ($result.candidate_signature -cne 'same_publisher_verified' -or $result.current_user_signing_key -cne 'matching_key_present_not_exercised' -or $result.approval_granted -or $result.signing_attempted -or $result.trust_changed -or $result.installation_attempted) {throw 'SIGNING_PREFLIGHT_POSITIVE_FAILED'}
    if ($result.observed_installed_sha256 -cne ('a'*64) -or $result.observed_candidate_sha256 -cne ('b'*64)) {throw 'SIGNING_PREFLIGHT_DIGEST_LOST'}
    foreach ($invalid in @(('B'*64),('0'*64),'short',$null,42)) {
        $fixtureCandidate=$candidate.PSObject.Copy()
        $fixtureCandidate.sha256=$invalid
        $fixtureResult=Get-ReleaseSigningReadiness $installed $fixtureCandidate $cert $true
        if ($null -ne $fixtureResult.observed_candidate_sha256 -or $fixtureResult.approval_granted) {throw 'SIGNING_PREFLIGHT_INVALID_DIGEST_ACCEPTED'}
    }
    if ($null -ne (Get-ReleaseSigningReadiness $installed $null $cert $false).observed_candidate_sha256) {throw 'SIGNING_PREFLIGHT_UNREQUESTED_DIGEST'}
    $candidate.thumbprint='B'*40
    if ((Get-ReleaseSigningReadiness $installed $candidate $cert $true).candidate_signature -cne 'publisher_mismatch') {throw 'SIGNING_PREFLIGHT_MISMATCH_ACCEPTED'}
    $candidate.status='NotSigned'
    if ((Get-ReleaseSigningReadiness $installed $candidate $cert $true).candidate_signature -cne 'signature_unverified') {throw 'SIGNING_PREFLIGHT_UNSIGNED_ACCEPTED'}
    if ((Get-ReleaseSigningReadiness $installed $null $null $false).current_user_signing_key -cne 'matching_certificate_missing') {throw 'SIGNING_PREFLIGHT_MISSING_CERTIFICATE'}
    foreach ($case in @(@('has_private_key','private_key_not_available'),@('time_valid','certificate_outside_validity'),@('code_signing_eku','code_signing_eku_missing'))) {
        $fixtureCert=$cert.PSObject.Copy()
        $fixtureCert.($case[0])=$false
        if ((Get-ReleaseSigningReadiness $installed $null $fixtureCert $false).current_user_signing_key -cne $case[1]) {throw 'SIGNING_PREFLIGHT_CERTIFICATE_STATE'}
    }
    if ((Get-ReleaseSigningReadiness $installed $null $null $false $true).current_user_signing_key -cne 'certificate_store_unavailable') {throw 'SIGNING_PREFLIGHT_STORE_FAILURE_MISCLASSIFIED'}
    if ((Get-ReleaseSigningReadiness $installed $null $cert $false $true).current_user_signing_key -cne 'certificate_store_unavailable') {throw 'SIGNING_PREFLIGHT_STORE_FAILURE_ACCEPTED'}
    $cert.has_private_key='true'
    if ((Get-ReleaseSigningReadiness $installed $null $cert $false).current_user_signing_key -cne 'private_key_not_available') {throw 'SIGNING_PREFLIGHT_UNTYPED_KEY_ACCEPTED'}
    $installed.status='HashMismatch'
    if ((Get-ReleaseSigningReadiness $installed $candidate $cert $true).state -cne 'installed_signature_unverified') {throw 'SIGNING_PREFLIGHT_INVALID_INSTALLED_ACCEPTED'}
    Write-Output 'WINDOWS_RELEASE_SIGNING_PREFLIGHT_FIXTURES_OK'
    return
}
if ([string]::IsNullOrWhiteSpace($InstalledExe)) {throw 'SIGNING_PREFLIGHT_INSTALLED_EXE_REQUIRED'}
$installed=Read-LocalSignature $InstalledExe '.exe'
$candidate=$null
$cert=$null
$certificateReadFailed=$false
if ($installed.status -ceq 'Valid' -and $installed.thumbprint -cmatch '^[0-9A-F]{40}$') {
    try {$cert=Read-MatchingLocalSigningCertificate $installed.thumbprint}
    catch {$certificateReadFailed=$true}
}
if (-not [string]::IsNullOrWhiteSpace($CandidateEngine)) {
    $candidate=Read-LocalSignature $CandidateEngine '.ps1'
}
Get-ReleaseSigningReadiness $installed $candidate $cert (-not [string]::IsNullOrWhiteSpace($CandidateEngine)) $certificateReadFailed | ConvertTo-Json -Compress
 -and
        $Record.sha256 -cne ('0'*64)) {return $Record.sha256}
    return $null
}
function Get-ReleaseSigningReadiness {
    param([object]$Installed,[object]$Candidate,[object]$LocalCertificate,[bool]$CandidateRequested,[bool]$CertificateReadFailed=$false)
    $state='installed_signature_unverified'
    $publisher=$null
    $candidateState=if ($CandidateRequested) {'not_verified'} else {'not_requested'}
    $keyState='not_checked'
    if ($null -ne $Installed -and $Installed.status -ceq 'Valid' -and
        $Installed.thumbprint -is [string] -and $Installed.thumbprint -cmatch '^[0-9A-F]{40}$') {
        $publisher=$Installed.thumbprint
        $state='installed_publisher_verified'
        if ($CandidateRequested) {
            $candidateState='signature_unverified'
            if ($null -ne $Candidate -and $Candidate.status -ceq 'Valid') {
                $candidateState=if ($Candidate.thumbprint -ceq $publisher) {'same_publisher_verified'} else {'publisher_mismatch'}
            }
        }
        $keyState='matching_certificate_missing'
        if ($CertificateReadFailed) {
            $keyState='certificate_store_unavailable'
        } elseif ($null -ne $LocalCertificate -and $LocalCertificate.thumbprint -ceq $publisher) {
            if ($LocalCertificate.has_private_key -isnot [bool] -or -not $LocalCertificate.has_private_key) {
                $keyState='private_key_not_available'
            } elseif ($LocalCertificate.time_valid -isnot [bool] -or -not $LocalCertificate.time_valid) {
                $keyState='certificate_outside_validity'
            } elseif ($LocalCertificate.code_signing_eku -isnot [bool] -or -not $LocalCertificate.code_signing_eku) {
                $keyState='code_signing_eku_missing'
            } else {
                # HasPrivateKey is not proof that the provider can actually sign.
                $keyState='matching_key_present_not_exercised'
            }
        }
    }
    [pscustomobject]@{
        schema='mel.windows-release-signing-preflight.v1'
        state=$state
        observed_installed_publisher=$publisher
        candidate_signature=$candidateState
        current_user_signing_key=$keyState
        signing_attempted=$false
        approval_granted=$false
        trust_changed=$false
        installation_attempted=$false
    }
}
function Read-LocalSignature([string]$Path,[string]$Extension) {
    $file=Get-Item -LiteralPath $Path -Force -ErrorAction Stop
    if ($file.PSIsContainer -or $file.Extension -ine $Extension -or
        ($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0 -or
        $file.FullName -notmatch '^[A-Za-z]:\\' -or
        $file.FullName.Substring(2).Contains(':')) { throw 'SIGNING_PREFLIGHT_INVALID_FILE' }
    $signature=Get-AuthenticodeSignature -LiteralPath $file.FullName
    [pscustomobject]@{
        status=[string]$signature.Status
        thumbprint=if ($null -ne $signature.SignerCertificate) {
            $signature.SignerCertificate.Thumbprint.ToUpperInvariant()
        } else {$null}
    }
}
function Read-MatchingLocalSigningCertificate([string]$Publisher) {
    if ($Publisher -cnotmatch '^[0-9A-F]{40}$') {return $null}
    # Open an existing store read-only; a provider/access failure is not proof
    # of absence. Do not create a store or import any certificate.
    $store=[Security.Cryptography.X509Certificates.X509Store]::new('My',[Security.Cryptography.X509Certificates.StoreLocation]::CurrentUser)
    $matches=$null
    try {
        $store.Open([Security.Cryptography.X509Certificates.OpenFlags]::ReadOnly -bor [Security.Cryptography.X509Certificates.OpenFlags]::OpenExistingOnly)
        $matches=$store.Certificates.Find([Security.Cryptography.X509Certificates.X509FindType]::FindByThumbprint,$Publisher,$false)
        if ($matches.Count -eq 0) {return $null}
        if ($matches.Count -ne 1) {throw 'SIGNING_PREFLIGHT_CERTIFICATE_AMBIGUOUS'}
        $certificate=$matches[0]
        $now=[DateTime]::UtcNow
        $eku=@($certificate.Extensions | Where-Object {$_.Oid.Value -eq '2.5.29.37'} | ForEach-Object {$_.EnhancedKeyUsages} | ForEach-Object {$_.Value})
        [pscustomobject]@{
            thumbprint=$certificate.Thumbprint.ToUpperInvariant()
            has_private_key=[bool]$certificate.HasPrivateKey
            time_valid=($certificate.NotBefore.ToUniversalTime() -le $now -and $certificate.NotAfter.ToUniversalTime() -ge $now)
            code_signing_eku=('1.3.6.1.5.5.7.3.3' -in $eku)
        }
    } finally {
        if ($null -ne $matches) {foreach ($item in $matches) {$item.Dispose()}}
        $store.Dispose()
    }
}
if ($FixtureOnly) {
    if ($InstalledExe -or $CandidateEngine) {throw 'SIGNING_PREFLIGHT_FIXTURE_CONFLICT'}
    $pin='A'*40
    $installed=[pscustomobject]@{status='Valid';thumbprint=$pin}
    $candidate=[pscustomobject]@{status='Valid';thumbprint=$pin}
    $cert=[pscustomobject]@{thumbprint=$pin;has_private_key=$true;time_valid=$true;code_signing_eku=$true}
    $result=Get-ReleaseSigningReadiness $installed $candidate $cert $true
    if ($result.candidate_signature -cne 'same_publisher_verified' -or $result.current_user_signing_key -cne 'matching_key_present_not_exercised' -or $result.approval_granted -or $result.signing_attempted -or $result.trust_changed -or $result.installation_attempted) {throw 'SIGNING_PREFLIGHT_POSITIVE_FAILED'}
    $candidate.thumbprint='B'*40
    if ((Get-ReleaseSigningReadiness $installed $candidate $cert $true).candidate_signature -cne 'publisher_mismatch') {throw 'SIGNING_PREFLIGHT_MISMATCH_ACCEPTED'}
    $candidate.status='NotSigned'
    if ((Get-ReleaseSigningReadiness $installed $candidate $cert $true).candidate_signature -cne 'signature_unverified') {throw 'SIGNING_PREFLIGHT_UNSIGNED_ACCEPTED'}
    if ((Get-ReleaseSigningReadiness $installed $null $null $false).current_user_signing_key -cne 'matching_certificate_missing') {throw 'SIGNING_PREFLIGHT_MISSING_CERTIFICATE'}
    foreach ($case in @(@('has_private_key','private_key_not_available'),@('time_valid','certificate_outside_validity'),@('code_signing_eku','code_signing_eku_missing'))) {
        $fixtureCert=$cert.PSObject.Copy()
        $fixtureCert.($case[0])=$false
        if ((Get-ReleaseSigningReadiness $installed $null $fixtureCert $false).current_user_signing_key -cne $case[1]) {throw 'SIGNING_PREFLIGHT_CERTIFICATE_STATE'}
    }
    if ((Get-ReleaseSigningReadiness $installed $null $null $false $true).current_user_signing_key -cne 'certificate_store_unavailable') {throw 'SIGNING_PREFLIGHT_STORE_FAILURE_MISCLASSIFIED'}
    if ((Get-ReleaseSigningReadiness $installed $null $cert $false $true).current_user_signing_key -cne 'certificate_store_unavailable') {throw 'SIGNING_PREFLIGHT_STORE_FAILURE_ACCEPTED'}
    $cert.has_private_key='true'
    if ((Get-ReleaseSigningReadiness $installed $null $cert $false).current_user_signing_key -cne 'private_key_not_available') {throw 'SIGNING_PREFLIGHT_UNTYPED_KEY_ACCEPTED'}
    $installed.status='HashMismatch'
    if ((Get-ReleaseSigningReadiness $installed $candidate $cert $true).state -cne 'installed_signature_unverified') {throw 'SIGNING_PREFLIGHT_INVALID_INSTALLED_ACCEPTED'}
    Write-Output 'WINDOWS_RELEASE_SIGNING_PREFLIGHT_FIXTURES_OK'
    return
}
if ([string]::IsNullOrWhiteSpace($InstalledExe)) {throw 'SIGNING_PREFLIGHT_INSTALLED_EXE_REQUIRED'}
$installed=Read-LocalSignature $InstalledExe '.exe'
$candidate=$null
$cert=$null
$certificateReadFailed=$false
if ($installed.status -ceq 'Valid' -and $installed.thumbprint -cmatch '^[0-9A-F]{40}$') {
    try {$cert=Read-MatchingLocalSigningCertificate $installed.thumbprint}
    catch {$certificateReadFailed=$true}
}
if (-not [string]::IsNullOrWhiteSpace($CandidateEngine)) {
    $candidate=Read-LocalSignature $CandidateEngine '.ps1'
}
Get-ReleaseSigningReadiness $installed $candidate $cert (-not [string]::IsNullOrWhiteSpace($CandidateEngine)) $certificateReadFailed | ConvertTo-Json -Compress
 -or $before -cne $after -or $before -cne $pathDigest) {
            throw 'SIGNING_PREFLIGHT_FILE_CHANGED'
        }
        [pscustomobject]@{
            status=[string]$signature.Status
            sha256=$before
            thumbprint=if ($null -ne $signature.SignerCertificate) {
                $signature.SignerCertificate.Thumbprint.ToUpperInvariant()
            } else {$null}
        }
    } finally {
        $stream.Dispose()
    }
}
function Read-MatchingLocalSigningCertificate([string]$Publisher) {
    if ($Publisher -cnotmatch '^[0-9A-F]{40}$') {return $null}
    # Open an existing store read-only; a provider/access failure is not proof
    # of absence. Do not create a store or import any certificate.
    $store=[Security.Cryptography.X509Certificates.X509Store]::new('My',[Security.Cryptography.X509Certificates.StoreLocation]::CurrentUser)
    $matches=$null
    try {
        $store.Open([Security.Cryptography.X509Certificates.OpenFlags]::ReadOnly -bor [Security.Cryptography.X509Certificates.OpenFlags]::OpenExistingOnly)
        $matches=$store.Certificates.Find([Security.Cryptography.X509Certificates.X509FindType]::FindByThumbprint,$Publisher,$false)
        if ($matches.Count -eq 0) {return $null}
        if ($matches.Count -ne 1) {throw 'SIGNING_PREFLIGHT_CERTIFICATE_AMBIGUOUS'}
        $certificate=$matches[0]
        $now=[DateTime]::UtcNow
        $eku=@($certificate.Extensions | Where-Object {$_.Oid.Value -eq '2.5.29.37'} | ForEach-Object {$_.EnhancedKeyUsages} | ForEach-Object {$_.Value})
        [pscustomobject]@{
            thumbprint=$certificate.Thumbprint.ToUpperInvariant()
            has_private_key=[bool]$certificate.HasPrivateKey
            time_valid=($certificate.NotBefore.ToUniversalTime() -le $now -and $certificate.NotAfter.ToUniversalTime() -ge $now)
            code_signing_eku=('1.3.6.1.5.5.7.3.3' -in $eku)
        }
    } finally {
        if ($null -ne $matches) {foreach ($item in $matches) {$item.Dispose()}}
        $store.Dispose()
    }
}
if ($FixtureOnly) {
    if ($InstalledExe -or $CandidateEngine) {throw 'SIGNING_PREFLIGHT_FIXTURE_CONFLICT'}
    $pin='A'*40
    $installed=[pscustomobject]@{status='Valid';thumbprint=$pin}
    $candidate=[pscustomobject]@{status='Valid';thumbprint=$pin}
    $cert=[pscustomobject]@{thumbprint=$pin;has_private_key=$true;time_valid=$true;code_signing_eku=$true}
    $result=Get-ReleaseSigningReadiness $installed $candidate $cert $true
    if ($result.candidate_signature -cne 'same_publisher_verified' -or $result.current_user_signing_key -cne 'matching_key_present_not_exercised' -or $result.approval_granted -or $result.signing_attempted -or $result.trust_changed -or $result.installation_attempted) {throw 'SIGNING_PREFLIGHT_POSITIVE_FAILED'}
    $candidate.thumbprint='B'*40
    if ((Get-ReleaseSigningReadiness $installed $candidate $cert $true).candidate_signature -cne 'publisher_mismatch') {throw 'SIGNING_PREFLIGHT_MISMATCH_ACCEPTED'}
    $candidate.status='NotSigned'
    if ((Get-ReleaseSigningReadiness $installed $candidate $cert $true).candidate_signature -cne 'signature_unverified') {throw 'SIGNING_PREFLIGHT_UNSIGNED_ACCEPTED'}
    if ((Get-ReleaseSigningReadiness $installed $null $null $false).current_user_signing_key -cne 'matching_certificate_missing') {throw 'SIGNING_PREFLIGHT_MISSING_CERTIFICATE'}
    foreach ($case in @(@('has_private_key','private_key_not_available'),@('time_valid','certificate_outside_validity'),@('code_signing_eku','code_signing_eku_missing'))) {
        $fixtureCert=$cert.PSObject.Copy()
        $fixtureCert.($case[0])=$false
        if ((Get-ReleaseSigningReadiness $installed $null $fixtureCert $false).current_user_signing_key -cne $case[1]) {throw 'SIGNING_PREFLIGHT_CERTIFICATE_STATE'}
    }
    if ((Get-ReleaseSigningReadiness $installed $null $null $false $true).current_user_signing_key -cne 'certificate_store_unavailable') {throw 'SIGNING_PREFLIGHT_STORE_FAILURE_MISCLASSIFIED'}
    if ((Get-ReleaseSigningReadiness $installed $null $cert $false $true).current_user_signing_key -cne 'certificate_store_unavailable') {throw 'SIGNING_PREFLIGHT_STORE_FAILURE_ACCEPTED'}
    $cert.has_private_key='true'
    if ((Get-ReleaseSigningReadiness $installed $null $cert $false).current_user_signing_key -cne 'private_key_not_available') {throw 'SIGNING_PREFLIGHT_UNTYPED_KEY_ACCEPTED'}
    $installed.status='HashMismatch'
    if ((Get-ReleaseSigningReadiness $installed $candidate $cert $true).state -cne 'installed_signature_unverified') {throw 'SIGNING_PREFLIGHT_INVALID_INSTALLED_ACCEPTED'}
    Write-Output 'WINDOWS_RELEASE_SIGNING_PREFLIGHT_FIXTURES_OK'
    return
}
if ([string]::IsNullOrWhiteSpace($InstalledExe)) {throw 'SIGNING_PREFLIGHT_INSTALLED_EXE_REQUIRED'}
$installed=Read-LocalSignature $InstalledExe '.exe'
$candidate=$null
$cert=$null
$certificateReadFailed=$false
if ($installed.status -ceq 'Valid' -and $installed.thumbprint -cmatch '^[0-9A-F]{40}$') {
    try {$cert=Read-MatchingLocalSigningCertificate $installed.thumbprint}
    catch {$certificateReadFailed=$true}
}
if (-not [string]::IsNullOrWhiteSpace($CandidateEngine)) {
    $candidate=Read-LocalSignature $CandidateEngine '.ps1'
}
Get-ReleaseSigningReadiness $installed $candidate $cert (-not [string]::IsNullOrWhiteSpace($CandidateEngine)) $certificateReadFailed | ConvertTo-Json -Compress
 -and
        $Record.sha256 -cne ('0'*64)) {return $Record.sha256}
    return $null
}
function Get-ReleaseSigningReadiness {
    param([object]$Installed,[object]$Candidate,[object]$LocalCertificate,[bool]$CandidateRequested,[bool]$CertificateReadFailed=$false)
    $state='installed_signature_unverified'
    $publisher=$null
    $candidateState=if ($CandidateRequested) {'not_verified'} else {'not_requested'}
    $keyState='not_checked'
    if ($null -ne $Installed -and $Installed.status -ceq 'Valid' -and
        $Installed.thumbprint -is [string] -and $Installed.thumbprint -cmatch '^[0-9A-F]{40}$') {
        $publisher=$Installed.thumbprint
        $state='installed_publisher_verified'
        if ($CandidateRequested) {
            $candidateState='signature_unverified'
            if ($null -ne $Candidate -and $Candidate.status -ceq 'Valid') {
                $candidateState=if ($Candidate.thumbprint -ceq $publisher) {'same_publisher_verified'} else {'publisher_mismatch'}
            }
        }
        $keyState='matching_certificate_missing'
        if ($CertificateReadFailed) {
            $keyState='certificate_store_unavailable'
        } elseif ($null -ne $LocalCertificate -and $LocalCertificate.thumbprint -ceq $publisher) {
            if ($LocalCertificate.has_private_key -isnot [bool] -or -not $LocalCertificate.has_private_key) {
                $keyState='private_key_not_available'
            } elseif ($LocalCertificate.time_valid -isnot [bool] -or -not $LocalCertificate.time_valid) {
                $keyState='certificate_outside_validity'
            } elseif ($LocalCertificate.code_signing_eku -isnot [bool] -or -not $LocalCertificate.code_signing_eku) {
                $keyState='code_signing_eku_missing'
            } else {
                # HasPrivateKey is not proof that the provider can actually sign.
                $keyState='matching_key_present_not_exercised'
            }
        }
    }
    [pscustomobject]@{
        schema='mel.windows-release-signing-preflight.v1'
        state=$state
        observed_installed_publisher=$publisher
        candidate_signature=$candidateState
        current_user_signing_key=$keyState
        signing_attempted=$false
        approval_granted=$false
        trust_changed=$false
        installation_attempted=$false
    }
}
function Read-LocalSignature([string]$Path,[string]$Extension) {
    $file=Get-Item -LiteralPath $Path -Force -ErrorAction Stop
    if ($file.PSIsContainer -or $file.Extension -ine $Extension -or
        ($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0 -or
        $file.FullName -notmatch '^[A-Za-z]:\\' -or
        $file.FullName.Substring(2).Contains(':')) { throw 'SIGNING_PREFLIGHT_INVALID_FILE' }
    $signature=Get-AuthenticodeSignature -LiteralPath $file.FullName
    [pscustomobject]@{
        status=[string]$signature.Status
        thumbprint=if ($null -ne $signature.SignerCertificate) {
            $signature.SignerCertificate.Thumbprint.ToUpperInvariant()
        } else {$null}
    }
}
function Read-MatchingLocalSigningCertificate([string]$Publisher) {
    if ($Publisher -cnotmatch '^[0-9A-F]{40}$') {return $null}
    # Open an existing store read-only; a provider/access failure is not proof
    # of absence. Do not create a store or import any certificate.
    $store=[Security.Cryptography.X509Certificates.X509Store]::new('My',[Security.Cryptography.X509Certificates.StoreLocation]::CurrentUser)
    $matches=$null
    try {
        $store.Open([Security.Cryptography.X509Certificates.OpenFlags]::ReadOnly -bor [Security.Cryptography.X509Certificates.OpenFlags]::OpenExistingOnly)
        $matches=$store.Certificates.Find([Security.Cryptography.X509Certificates.X509FindType]::FindByThumbprint,$Publisher,$false)
        if ($matches.Count -eq 0) {return $null}
        if ($matches.Count -ne 1) {throw 'SIGNING_PREFLIGHT_CERTIFICATE_AMBIGUOUS'}
        $certificate=$matches[0]
        $now=[DateTime]::UtcNow
        $eku=@($certificate.Extensions | Where-Object {$_.Oid.Value -eq '2.5.29.37'} | ForEach-Object {$_.EnhancedKeyUsages} | ForEach-Object {$_.Value})
        [pscustomobject]@{
            thumbprint=$certificate.Thumbprint.ToUpperInvariant()
            has_private_key=[bool]$certificate.HasPrivateKey
            time_valid=($certificate.NotBefore.ToUniversalTime() -le $now -and $certificate.NotAfter.ToUniversalTime() -ge $now)
            code_signing_eku=('1.3.6.1.5.5.7.3.3' -in $eku)
        }
    } finally {
        if ($null -ne $matches) {foreach ($item in $matches) {$item.Dispose()}}
        $store.Dispose()
    }
}
if ($FixtureOnly) {
    if ($InstalledExe -or $CandidateEngine) {throw 'SIGNING_PREFLIGHT_FIXTURE_CONFLICT'}
    $pin='A'*40
    $installed=[pscustomobject]@{status='Valid';thumbprint=$pin}
    $candidate=[pscustomobject]@{status='Valid';thumbprint=$pin}
    $cert=[pscustomobject]@{thumbprint=$pin;has_private_key=$true;time_valid=$true;code_signing_eku=$true}
    $result=Get-ReleaseSigningReadiness $installed $candidate $cert $true
    if ($result.candidate_signature -cne 'same_publisher_verified' -or $result.current_user_signing_key -cne 'matching_key_present_not_exercised' -or $result.approval_granted -or $result.signing_attempted -or $result.trust_changed -or $result.installation_attempted) {throw 'SIGNING_PREFLIGHT_POSITIVE_FAILED'}
    $candidate.thumbprint='B'*40
    if ((Get-ReleaseSigningReadiness $installed $candidate $cert $true).candidate_signature -cne 'publisher_mismatch') {throw 'SIGNING_PREFLIGHT_MISMATCH_ACCEPTED'}
    $candidate.status='NotSigned'
    if ((Get-ReleaseSigningReadiness $installed $candidate $cert $true).candidate_signature -cne 'signature_unverified') {throw 'SIGNING_PREFLIGHT_UNSIGNED_ACCEPTED'}
    if ((Get-ReleaseSigningReadiness $installed $null $null $false).current_user_signing_key -cne 'matching_certificate_missing') {throw 'SIGNING_PREFLIGHT_MISSING_CERTIFICATE'}
    foreach ($case in @(@('has_private_key','private_key_not_available'),@('time_valid','certificate_outside_validity'),@('code_signing_eku','code_signing_eku_missing'))) {
        $fixtureCert=$cert.PSObject.Copy()
        $fixtureCert.($case[0])=$false
        if ((Get-ReleaseSigningReadiness $installed $null $fixtureCert $false).current_user_signing_key -cne $case[1]) {throw 'SIGNING_PREFLIGHT_CERTIFICATE_STATE'}
    }
    if ((Get-ReleaseSigningReadiness $installed $null $null $false $true).current_user_signing_key -cne 'certificate_store_unavailable') {throw 'SIGNING_PREFLIGHT_STORE_FAILURE_MISCLASSIFIED'}
    if ((Get-ReleaseSigningReadiness $installed $null $cert $false $true).current_user_signing_key -cne 'certificate_store_unavailable') {throw 'SIGNING_PREFLIGHT_STORE_FAILURE_ACCEPTED'}
    $cert.has_private_key='true'
    if ((Get-ReleaseSigningReadiness $installed $null $cert $false).current_user_signing_key -cne 'private_key_not_available') {throw 'SIGNING_PREFLIGHT_UNTYPED_KEY_ACCEPTED'}
    $installed.status='HashMismatch'
    if ((Get-ReleaseSigningReadiness $installed $candidate $cert $true).state -cne 'installed_signature_unverified') {throw 'SIGNING_PREFLIGHT_INVALID_INSTALLED_ACCEPTED'}
    Write-Output 'WINDOWS_RELEASE_SIGNING_PREFLIGHT_FIXTURES_OK'
    return
}
if ([string]::IsNullOrWhiteSpace($InstalledExe)) {throw 'SIGNING_PREFLIGHT_INSTALLED_EXE_REQUIRED'}
$installed=Read-LocalSignature $InstalledExe '.exe'
$candidate=$null
$cert=$null
$certificateReadFailed=$false
if ($installed.status -ceq 'Valid' -and $installed.thumbprint -cmatch '^[0-9A-F]{40}$') {
    try {$cert=Read-MatchingLocalSigningCertificate $installed.thumbprint}
    catch {$certificateReadFailed=$true}
}
if (-not [string]::IsNullOrWhiteSpace($CandidateEngine)) {
    $candidate=Read-LocalSignature $CandidateEngine '.ps1'
}
Get-ReleaseSigningReadiness $installed $candidate $cert (-not [string]::IsNullOrWhiteSpace($CandidateEngine)) $certificateReadFailed | ConvertTo-Json -Compress
