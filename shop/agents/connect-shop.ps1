# Logs in as the shop admin, creates the agents' API key and writes it to .env.
# Run it once, after Seed:AdminPassword is set and the API has been restarted.
$api = "http://localhost:5290"
$h = @{ "X-Tenant" = "default" }
$email = "admin@tiendaza.se"
$secure = Read-Host "Admin password for $email" -AsSecureString
$password = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure))

$login = Invoke-RestMethod "$api/api/auth/login" -Method Post -Headers $h -ContentType "application/json" `
  -Body (@{ email = $email; password = $password } | ConvertTo-Json)
$admin = $h + @{ Authorization = "Bearer $($login.accessToken)" }

$k = Invoke-RestMethod "$api/api/admin/api-keys" -Method Post -Headers $admin -ContentType "application/json" `
  -Body (@{ name = "kipora-agents"; scopes = @("orders:read", "orders:write", "refunds:write", "sales:read", "emails:send") } | ConvertTo-Json)

$envFile = Join-Path $PSScriptRoot ".env"
$lines = @(Get-Content $envFile | Where-Object { $_ -notmatch '^SHOP_API_KEY=' }) + "SHOP_API_KEY=$($k.key)"
$lines | Set-Content $envFile -Encoding ascii
"Done: SHOP_API_KEY written to agents\.env (not shown)."
