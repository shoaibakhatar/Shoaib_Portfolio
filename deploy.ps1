# Builds clean dist/ folder and deploys to Cloudflare Pages via Wrangler
param(
  [string]$ProjectName = "shoaib-cv",
  [string]$Branch = "main"
)

$ErrorActionPreference = "Stop"

# 1. Check Wrangler auth
wrangler whoami
if ($LASTEXITCODE -ne 0) {
  Write-Host "Wrangler auth expired or missing. Run: wrangler login" -ForegroundColor Yellow
  exit 1
}

# 2. Build clean static output in dist/
if (Test-Path "dist") { Remove-Item -Recurse -Force "dist" }
New-Item -ItemType Directory -Force -Path "dist" | Out-Null

$files = @(
  "index.html",
  "style.css",
  "paho-mqtt.min.js",
  "CNAME",
  "robots.txt",
  "sitemap.xml",
  "site.webmanifest",
  "_headers",
  "favicon.ico",
  "favicon-48x48.png",
  "favicon-96x96.png",
  "favicon-192x192.png",
  "favicon-512x512.png",
  "apple-touch-icon.png",
  "shoaib_portrait.png",
  "optimization_in_structure.png",
  "robert_robot.png",
  "robert_robot_blink.png"
)

foreach ($f in $files) {
  if (Test-Path $f) {
    Copy-Item $f (Join-Path "dist" $f) -Force
  }
}

# 3. Ensure Pages project exists (do not fail if it already exists)
$prevEap = $ErrorActionPreference
$ErrorActionPreference = "Continue"
wrangler pages project create $ProjectName --production-branch $Branch 2>$null
$ErrorActionPreference = $prevEap

# 4. Deploy dist/
wrangler pages deploy dist --project-name $ProjectName --branch $Branch --commit-dirty=true
