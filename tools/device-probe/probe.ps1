# 實機測試：印表機、讀卡元件、裝置盤點。只用 Windows 內建的 PowerShell（3.0 以上），不用安裝任何東西。
# 只讀設定，不改設定、不讀卡片、不開既有系統的資料夾；只在自己的資料夾寫結果檔，暫存的瀏覽器設定用完就刪。
# 這個檔開頭的 BOM 要留著：舊版 PowerShell 靠它才認得中文。
param([switch]$InventoryOnly, [string]$ResultPath = '')

$ErrorActionPreference = 'Stop'
$script:Here = Split-Path -Parent $MyInvocation.MyCommand.Path
$script:Report = New-Object System.Collections.ArrayList
$script:WindowTitle = 'Clinova device probe'
$script:NoAnswer = '沒有回答完'

# ---- 結果檔 ----

# 電腦名稱、登入帳號、網路位址不寫進結果。
function Protect-Text([string]$Text) {
  $Text = $Text -replace '\\\\[^\\]+\\', '（網路）\'
  $Text = $Text -replace '(?<!\d)\d{1,3}(\.\d{1,3}){3}(?!\d)', '（位址）'
  $Text = $Text -replace '(?i)(\\Users\\)[^\\]+', '$1（已隱去）'
  foreach ($name in @($env:COMPUTERNAME, $env:USERNAME)) {
    if ($name -and $name.Length -ge 3) { $Text = $Text -replace [regex]::Escape($name), '（已隱去）' }
  }
  return $Text
}

function Add-Line([string]$Text) {
  [void]$script:Report.Add($Text)
  Write-Host $Text
  # 每一行都馬上接在檔案後面：中途關掉視窗，前面的結果還在。
  $encoding = New-Object Text.UTF8Encoding $true
  for ($i = 0; $i -lt 5; $i++) {
    try { [IO.File]::AppendAllText($script:ResultPath, "$Text`r`n", $encoding); return } catch { Start-Sleep -Milliseconds 200 }
  }
  # 隨身碟寫不進去：整份改存到這台電腦的暫存資料夾。
  try {
    $script:ResultPath = Join-Path ([IO.Path]::GetTempPath()) ('clinova-result-{0:yyyyMMdd-HHmmss}.txt' -f (Get-Date))
    [IO.File]::WriteAllLines($script:ResultPath, [string[]]$script:Report, $encoding)
    Write-Host "原本的位置寫不進去，結果改存在：$script:ResultPath"
  } catch { Write-Host '結果存不了檔，請把這個視窗拍下來。' }
}

# 一段一段分開跑：某一段出錯就寫下來，後面照測。
function Invoke-Section([string]$Title, [scriptblock]$Action) {
  Add-Line ''
  Add-Line "== $Title =="
  try { & $Action } catch { Add-Line (Protect-Text "查不到或沒有測完，這一段出現錯誤：$($_.Exception.Message)") }
}

function Get-PortKind([string]$Port) {
  switch -Regex ($Port) {
    '^LPT' { return '平行埠（LPT）' }
    '^COM' { return '序列埠（COM）' }
    '^(USB|DOT4)' { return 'USB' }
    '^(IP_|WSD|\\\\|\d+\.)' { return '網路' }
    default { return '其他' }
  }
}

# ---- 問答 ----

function Read-Choice([string]$Question, [string[]]$Allowed) {
  # 丟掉問題出現之前多按的鍵，免得被當成這一題的答案。
  try { $Host.UI.RawUI.FlushInputBuffer() } catch { }
  for ($i = 0; $i -lt 20; $i++) {
    # 全形的數字與英文也收。
    $answer = ([string](Read-Host $Question)).Normalize([Text.NormalizationForm]::FormKC).Trim().ToUpperInvariant()
    if ($Allowed -contains $answer) { return $answer }
    Write-Host ('請輸入：' + (($Allowed | ForEach-Object { if ($_ -eq '') { '直接按 Enter' } else { $_ } }) -join '、') + '。打不出來的話，先按一下 Shift 切成英文')
  }
  throw $script:NoAnswer
}

function Read-YesNo([string]$Question) { return (Read-Choice "$Question (Y/N)" @('Y', 'N')) -eq 'Y' }

# ---- 裝置盤點 ----

# 造字檔：姓名與住址裡，標準字型沒有的字存在這裡。只看路徑、大小與日期，不複製。
function Write-EudcFiles {
  $fonts = Join-Path $env:SystemRoot 'Fonts'
  # 950 是繁體中文的字碼頁。
  $paths = @((Join-Path $fonts 'EUDC.TTE'), (Join-Path $fonts 'EUDC.EUF'))
  $names = @()
  if (Test-Path 'HKCU:\EUDC\950') { $key = Get-Item 'HKCU:\EUDC\950'; $names = @($key.GetValueNames()) }
  # SystemDefaultEUDCFont 是全部字型共用的，其他名稱是只給那一種字型用的。
  foreach ($name in $names) {
    $registered = [string]$key.GetValue($name)
    Add-Line (Protect-Text "登錄的造字檔（$name）：$registered")
    if (-not [IO.Path]::IsPathRooted($registered)) { $registered = Join-Path $fonts $registered }
    $paths = @($registered, [IO.Path]::ChangeExtension($registered, '.EUF')) + $paths
  }
  if ($names.Count -eq 0) { Add-Line '沒有登錄繁體中文的造字檔' }
  foreach ($path in @($paths | Sort-Object -Unique)) {
    $file = New-Object IO.FileInfo $path
    if ($file.Exists) { Add-Line (Protect-Text ('{0}：{1:N0} 位元組，{2:yyyy-MM-dd} 修改' -f $path, $file.Length, $file.LastWriteTime)) }
    else { Add-Line (Protect-Text "${path}：沒有") }
  }
}

function Get-SafeValue([scriptblock]$Block, $Default = '查不到') {
  try { $value = & $Block; if ($null -eq $value -or "$value" -eq '') { return $Default }; return $value } catch { return $Default }
}

function Find-Browser([string]$Exe) {
  foreach ($root in @('HKLM:\SOFTWARE', 'HKCU:\SOFTWARE', 'HKLM:\SOFTWARE\WOW6432Node')) {
    $key = "$root\Microsoft\Windows\CurrentVersion\App Paths\$Exe"
    $path = Get-SafeValue { (Get-Item -LiteralPath $key).GetValue('') } ''
    if ($path) { $path = $path.Trim('"'); if (Test-Path -LiteralPath $path) { return $path } }
  }
  return ''
}

function Get-FileVersion([string]$Path) {
  if (-not $Path) { return '沒有' }
  return Get-SafeValue { (Get-Item -LiteralPath $Path).VersionInfo.ProductVersion }
}

function Get-CardSoftware {
  $keys = @(
    'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall',
    'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall',
    'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall')
  # 一個一個讀：有些電腦的清單裡有壞掉的項目，跳過那一個就好。
  return @(Get-ChildItem $keys -ErrorAction SilentlyContinue | ForEach-Object {
    try {
      $name = [string]$_.GetValue('DisplayName'); $version = [string]$_.GetValue('DisplayVersion')
      if ($name -match '健保|讀卡機控制|csHIS|NHIICC|ciem6') { '{0}（{1}）' -f $name, $(if ($version) { $version } else { '沒寫版本' }) }
    } catch { }
  } | Sort-Object -Unique)
}

function Test-Console6Installed {
  return (Test-Path 'HKLM:\SOFTWARE\Classes\cshis6') -or (Test-Path 'HKCU:\SOFTWARE\Classes\cshis6')
}

function Get-Printers { return @(Get-WmiObject Win32_Printer) }

function Get-DefaultPrinter { return [string](Get-Printers | Where-Object { $_.Default } | Select-Object -First 1 | ForEach-Object { $_.Name }) }

function Write-Computer {
  $os = Get-SafeValue { Get-WmiObject Win32_OperatingSystem } $null
  if ($os) {
    Add-Line ('Windows：{0}，版本 {1}，{2}' -f $os.Caption.Trim(), $os.Version, $os.OSArchitecture)
    Add-Line ('記憶體：{0:N1} GB' -f ($os.TotalVisibleMemorySize / 1MB))
  } else { Add-Line 'Windows：查不到' }
  Add-Line ('處理器：' + (Get-SafeValue { @(Get-WmiObject Win32_Processor)[0].Name }))
  Add-Line ('系統磁碟：' + (Get-SafeValue {
    $disk = Get-WmiObject Win32_LogicalDisk -Filter "DeviceID='$env:SystemDrive'"
    '{0:N0} GB，剩 {1:N0} GB' -f ($disk.Size / 1GB), ($disk.FreeSpace / 1GB) }))
  Add-Line ('PowerShell：' + $PSVersionTable.PSVersion)
  Add-Line ('Chrome：' + (Get-FileVersion (Find-Browser 'chrome.exe')))
  Add-Line ('Edge：' + (Get-FileVersion (Find-Browser 'msedge.exe')))
}

function Write-Printers {
  $printers = @(Get-Printers)
  if ($printers.Count -eq 0) { Add-Line '沒有印表機' }
  foreach ($printer in $printers) {
    Add-Line (Protect-Text ('{0}｜驅動程式 {1}｜接法 {2}｜{3}{4}' -f $printer.Name, $printer.DriverName, (Get-PortKind $printer.PortName),
      $(if ($printer.Default) { '預設' } else { '不是預設' }), $(if ($printer.WorkOffline) { '｜離線' } else { '' })))
  }
}

function Write-Readers {
  # 裝置類別的代號：智慧卡讀卡機、連接埠（有些讀卡機接在 COM）。
  $classes = @{ '{50dd5230-ba8a-11d1-bf5d-0000f805f530}' = '讀卡機'; '{4d36e978-e325-11ce-bfc1-08002be10318}' = '連接埠' }
  $devices = @(Get-WmiObject Win32_PnPEntity | Where-Object { $_.ClassGuid -and $classes.ContainsKey($_.ClassGuid.ToLowerInvariant()) })
  foreach ($device in $devices) { Add-Line (Protect-Text ('{0}：{1}' -f $classes[$device.ClassGuid.ToLowerInvariant()], $device.Name)) }
  if ($devices.Count -eq 0) { Add-Line '沒有找到讀卡機或連接埠' }
}

function Write-CardSoftware {
  $software = @(Get-CardSoftware)
  foreach ($item in $software) { Add-Line (Protect-Text "已安裝：$item") }
  if ($software.Count -eq 0) { Add-Line '已安裝的程式裡沒有找到（舊版可能不會列在這裡）' }
  Add-Line ('控制軟體 6.0：' + $(if (Test-Console6Installed) { '有' } else { '沒有' }))
}

# ---- 只給這台電腦的瀏覽器連的小伺服器 ----

function Start-ProbeServer {
  $listener = New-Object Net.Sockets.TcpListener ([Net.IPAddress]::Loopback, 0)
  $listener.Start()
  $room = [Guid]::NewGuid().ToString('N')
  return @{ Listener = $listener; Room = $room; Base = ('http://localhost:{0}/{1}/' -f $listener.LocalEndpoint.Port, $room) }
}

function Send-Response($Stream, [string]$Status, [string]$Type, [byte[]]$Body) {
  $head = "HTTP/1.1 $Status`r`nContent-Type: $Type`r`nContent-Length: $($Body.Length)`r`nCache-Control: no-store`r`nConnection: close`r`n`r`n"
  $bytes = [Text.Encoding]::ASCII.GetBytes($head)
  $Stream.Write($bytes, 0, $bytes.Length)
  if ($Body.Length) { $Stream.Write($Body, 0, $Body.Length) }
}

# 處理一個連線；網頁回報結果時傳回內容，其餘傳回 $null。
function Receive-Request($Server, $Client) {
  $files = @{ 'print.html' = 'text/html; charset=utf-8'; 'card.html' = 'text/html; charset=utf-8'; 'documents.json' = 'application/json; charset=utf-8' }
  $Client.ReceiveTimeout = 1000
  $Client.SendTimeout = 5000
  $stream = $Client.GetStream()
  $buffer = New-Object byte[] 16384
  $length = 0; $headEnd = -1; $expected = 0
  while ($length -lt $buffer.Length) {
    $read = $stream.Read($buffer, $length, $buffer.Length - $length)
    if ($read -le 0) { break }
    $length += $read
    $text = [Text.Encoding]::ASCII.GetString($buffer, 0, $length)
    if ($headEnd -lt 0) {
      $headEnd = $text.IndexOf("`r`n`r`n")
      if ($headEnd -ge 0 -and $text.Substring(0, $headEnd) -match '(?im)^Content-Length:\s*(\d{1,5})\s*$') { $expected = [int]$Matches[1] }
    }
    if ($headEnd -ge 0 -and $length -ge $headEnd + 4 + $expected) { break }
  }
  if ($headEnd -lt 0) { return $null }
  $empty = New-Object byte[] 0
  if ($text -notmatch ('^(GET|POST) /' + $Server.Room + '/([a-z.]+)(\?[a-z]+)? HTTP/')) { Send-Response $stream '404 Not Found' 'text/plain' $empty; return $null }
  $method = $Matches[1]; $name = $Matches[2]
  if ($method -eq 'GET' -and $files.ContainsKey($name)) {
    Send-Response $stream '200 OK' $files[$name] ([IO.File]::ReadAllBytes((Join-Path $script:Here $name)))
    return $null
  }
  if ($method -eq 'POST' -and $name -eq 'result') {
    Send-Response $stream '200 OK' 'text/plain' $empty
    return $text.Substring($headEnd + 4)
  }
  Send-Response $stream '404 Not Found' 'text/plain' $empty
  return $null
}

# 等網頁回報；時間到了傳回 $null。
function Wait-PageResult($Server, [int]$Seconds) {
  $watch = [Diagnostics.Stopwatch]::StartNew()
  while ($watch.Elapsed.TotalSeconds -lt $Seconds) {
    if (-not $Server.Listener.Pending()) { Start-Sleep -Milliseconds 20; continue }
    $client = $Server.Listener.AcceptTcpClient()
    # 瀏覽器會先開幾條沒送東西的連線，讀不到就換下一條。
    try { $body = Receive-Request $Server $client } catch { $body = $null } finally { $client.Close() }
    if ($body) { try { return ConvertFrom-Json $body } catch { } }
  }
  return $null
}

# ---- 瀏覽器：用暫時的設定資料夾另開一個，不碰平常用的那一個 ----

function Start-ProbeBrowser([string]$Path, [string]$Url, [string]$Printer) {
  $userData = Join-Path ([IO.Path]::GetTempPath()) ('clinova-probe-' + [Guid]::NewGuid().ToString('N'))
  [void](New-Item -ItemType Directory -Path (Join-Path $userData 'Default'))
  $arguments = @("--user-data-dir=`"$userData`"", '--no-first-run', '--no-default-browser-check', '--disable-sync', '--disable-extensions', '--window-size=480,360', '--window-position=0,0')
  if ($Printer) {
    # 直接列印、不跳對話框；要用哪一台寫在這個暫時的設定裡，不改 Windows 的預設印表機。
    $arguments += '--kiosk-printing'
    $destination = @{ id = $Printer; origin = 'local'; account = ''; displayName = $Printer; extensionId = ''; extensionName = '' }
    $state = ConvertTo-Json -Compress -Depth 5 @{ version = 2; recentDestinations = @($destination); isHeaderFooterEnabled = $false }
    $preferences = ConvertTo-Json -Compress -Depth 5 @{ printing = @{ print_preview_sticky_settings = @{ appState = $state } } }
    [IO.File]::WriteAllText((Join-Path $userData 'Default\Preferences'), $preferences, (New-Object Text.UTF8Encoding $false))
  }
  [void](Start-Process -FilePath $Path -ArgumentList ($arguments + $Url) -PassThru)
  return $userData
}

# 只關掉用這個暫時資料夾開的瀏覽器，再刪掉資料夾。
function Stop-ProbeBrowser([string]$UserData) {
  $marker = Split-Path -Leaf $UserData
  if ($marker -notmatch '^clinova-probe-[0-9a-f]{32}$') { throw '暫存資料夾的名稱不對，不刪' }
  for ($i = 0; $i -lt 20; $i++) {
    @(Get-WmiObject Win32_Process -Filter "Name='chrome.exe' OR Name='msedge.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($marker) }) |
      ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    if (-not (Test-Path -LiteralPath $UserData)) { return }
    try { Remove-Item -LiteralPath $UserData -Recurse -Force; return } catch { Start-Sleep -Milliseconds 500 }
  }
  Write-Host "暫存資料夾沒刪掉，可以自己刪：$UserData"
}

# 收尾：出錯只提醒，不影響已經得到的結果。
function Close-Probe($Server, [string]$UserData) {
  try { if ($UserData) { Stop-ProbeBrowser $UserData } } catch { Write-Host "測試用的瀏覽器沒有關好，可以自己關：$($_.Exception.Message)" }
  try { $Server.Listener.Stop() } catch { }
}

# ---- 列印 ----

# 印在每一張最上面，才分得出是哪一次印的；print.html 用同樣的說法。
$script:Ways = @{ direct = '直接送印表機'; raw = '點陣式快速列印' }

function Get-Documents {
  # 分兩步：舊版 PowerShell 會把整個陣列當成一個東西傳回來。
  $documents = ConvertFrom-Json ([IO.File]::ReadAllText((Join-Path $script:Here 'documents.json'), [Text.Encoding]::UTF8))
  return $documents
}

# 透過 Windows 的印表機驅動程式直接印，不跳視窗。三份各一頁。
function Send-DirectPrint([string]$Printer) {
  Add-Type -AssemblyName System.Drawing
  $document = New-Object Drawing.Printing.PrintDocument
  $document.PrinterSettings.PrinterName = $Printer
  if (-not $document.PrinterSettings.IsValid) { throw '這台印表機現在不能用' }
  $document.DocumentName = 'Clinova print test'
  $document.PrintController = New-Object Drawing.Printing.StandardPrintController
  $script:PrintState = @{ Pages = @(Get-Documents); Index = 0; Failure = '' }
  $document.add_PrintPage({
    param($source, $page)
    try {
      # 紙張左上角往內 8 公釐開始印（單位是百分之一英寸），扣掉印表機本來就印不到的邊。
      $left = [Math]::Max(0, 31 - $page.PageSettings.HardMarginX)
      $top = [Math]::Max(0, 31 - $page.PageSettings.HardMarginY)
      $way = @{ text = '列印方式：' + $script:Ways.direct; size = 10 }
      foreach ($line in @($way) + $script:PrintState.Pages[$script:PrintState.Index].lines) {
        $font = New-Object Drawing.Font 'MingLiU', ([single]$line.size)
        $page.Graphics.DrawString([string]$line.text, $font, [Drawing.Brushes]::Black, [single]$left, [single]$top, [Drawing.StringFormat]::GenericTypographic)
        $top += $font.GetHeight($page.Graphics) * 1.15
        $font.Dispose()
      }
      $script:PrintState.Index++
      $page.HasMorePages = $script:PrintState.Index -lt $script:PrintState.Pages.Count
    } catch {
      $script:PrintState.Failure = "$_"
      $page.Cancel = $true
    }
  })
  try { $document.Print() } finally { $document.Dispose() }
  if ($script:PrintState.Failure) { throw $script:PrintState.Failure }
}

# 點陣式印表機自己的字型：送 ESC/P 控制碼與 Big5 文字，不經過驅動程式畫圖，通常快很多。
function Get-RawBytes {
  $big5 = [Text.Encoding]::GetEncoding(950)
  $bytes = New-Object Collections.Generic.List[byte]
  $bytes.AddRange([byte[]](0x1B, 0x40, 0x1C, 0x26)) # ESC @ 重設、FS & 開中文
  $way = @{ text = '列印方式：' + $script:Ways.raw }
  foreach ($line in @($way) + @(Get-Documents)[1].lines) { $bytes.AddRange([byte[]]$big5.GetBytes([string]$line.text + "`r`n")) }
  $bytes.AddRange([byte[]](0x1C, 0x2E, 0x0C)) # FS . 關中文、換頁
  return , $bytes.ToArray()
}

function Send-RawPrint([string]$Printer) {
  if (-not ('ClinovaProbe.RawPrinter' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
namespace ClinovaProbe {
  public static class RawPrinter {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct DocInfo { public string Name; public string Output; public string DataType; }
    [DllImport("winspool.drv", EntryPoint = "OpenPrinterW", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool OpenPrinter(string name, out IntPtr handle, IntPtr defaults);
    [DllImport("winspool.drv", SetLastError = true)] static extern bool ClosePrinter(IntPtr handle);
    [DllImport("winspool.drv", EntryPoint = "StartDocPrinterW", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern int StartDocPrinter(IntPtr handle, int level, ref DocInfo info);
    [DllImport("winspool.drv", SetLastError = true)] static extern bool EndDocPrinter(IntPtr handle);
    [DllImport("winspool.drv", SetLastError = true)] static extern bool StartPagePrinter(IntPtr handle);
    [DllImport("winspool.drv", SetLastError = true)] static extern bool EndPagePrinter(IntPtr handle);
    [DllImport("winspool.drv", SetLastError = true)] static extern bool WritePrinter(IntPtr handle, byte[] data, int count, out int written);
    static void Check(bool ok) { if (!ok) throw new Win32Exception(Marshal.GetLastWin32Error()); }
    public static void Send(string printer, byte[] data) {
      IntPtr handle;
      Check(OpenPrinter(printer, out handle, IntPtr.Zero));
      try {
        var info = new DocInfo { Name = "Clinova raw test", DataType = "RAW" };
        Check(StartDocPrinter(handle, 1, ref info) != 0);
        try {
          int written;
          Check(StartPagePrinter(handle));
          Check(WritePrinter(handle, data, data.Length, out written));
          if (written != data.Length) throw new InvalidOperationException("incomplete write");
          Check(EndPagePrinter(handle));
        } finally { EndDocPrinter(handle); }
      } finally { ClosePrinter(handle); }
    }
  }
}
'@
  }
  [ClinovaProbe.RawPrinter]::Send($Printer, (Get-RawBytes))
}

# 答案全是「好」才算通過；其餘寫出差在哪。
function Get-PrintVerdict($Answers) {
  if (-not $Answers.Printed) {
    # 晚印多半是缺紙、沒開或前面有工作卡住，不能當成這種列印方式不行。
    if ($Answers.Late -and -not $Answers.Dialog) { return '沒有結果：60 秒內沒有印，後來才印出來。請排除缺紙或沒開之後，再執行一次程式重測這一項' }
    $reason = '沒有從選的那一台印出來'
    if ($Answers.Dialog) { $reason += '、有跳出視窗' }
    if ($Answers.Elsewhere) { $reason += '、從別台印表機印出來' }
    return "不通過：$reason"
  }
  $reasons = @()
  if ($Answers.Dialog) { $reasons += '有跳出視窗' }
  if (-not $Answers.RightPrinter) { $reasons += '從別台印表機印出來' }
  if (-not $Answers.Complete) { $reasons += '張數或內容不完整' }
  if (-not $Answers.Clear) { $reasons += '字看不清楚' }
  if (-not $Answers.Aligned) { $reasons += '表格沒對齊' }
  if (-not $Answers.FastEnough) { $reasons += '太慢' }
  $time = '按下到開始印約 {0:N1} 秒' -f $Answers.Seconds
  # 造字印不印得出來要看這台電腦有沒有造字檔，只記錄，不影響通過與否。
  $time += '；造字：' + $Answers.Eudc
  if ($reasons.Count) { return '不通過：{0}（{1}）' -f ($reasons -join '、'), $time }
  return "通過（$time）"
}

function Show-Console {
  try { [void](New-Object -ComObject WScript.Shell).AppActivate($script:WindowTitle) } catch { }
}

function Read-PrintAnswers($Watch, [int]$Pages) {
  Show-Console
  Write-Host '等一下如果按鍵沒反應，先用滑鼠點一下這個黑色視窗的標題列。'
  $started = Read-Choice '印表機一開始動，就按 Enter；等了 60 秒都沒動，輸入 N 再按 Enter' @('', 'N')
  $answers = @{ Seconds = $Watch.Elapsed.TotalSeconds; Printed = ($started -eq '') }
  if (-not $answers.Printed) {
    $answers.Dialog = Read-YesNo '有跳出選印表機或其他的視窗嗎？'
    $answers.Elsewhere = Read-YesNo '是不是從別台印表機印出來了？'
    $answers.Late = Read-YesNo '看一下印表機有沒有紙、有沒有開，再等一下。後來有從選的那一台印出來嗎？'
    return $answers
  }
  Write-Host '等它全部印完，再回答下面幾題。'
  $eudc = Read-Choice '處方藥單「造字測試」那一行的 [ ] 裡面是：1 字，2 方框，3 空白，4 別的圖案（例如放大鏡、打勾）' @('1', '2', '3', '4')
  $answers.Eudc = @{ '1' = '印出字'; '2' = '方框'; '3' = '空白'; '4' = '別的圖案' }[$eudc]
  $answers.Dialog = Read-YesNo '中間有跳出選印表機或其他的視窗嗎？'
  $answers.RightPrinter = Read-YesNo '是從剛才選的那一台印出來的嗎？'
  $answers.Complete = Read-YesNo "$Pages 張都有印、內容沒有被切掉，也沒有亂碼嗎？「造字測試」那一行不算"
  $answers.Clear = Read-YesNo '每一行字都看得清楚嗎，包括最下面的小字？「造字測試」那一行不算'
  $answers.Aligned = Read-YesNo '表格右邊的直線有對齊嗎？'
  $answers.FastEnough = Read-YesNo '這個速度可以接受嗎？'
  return $answers
}

function Test-DirectPrint([string]$Printer, [bool]$Raw) {
  $watch = [Diagnostics.Stopwatch]::StartNew()
  if ($Raw) { Send-RawPrint $Printer; return Get-PrintVerdict (Read-PrintAnswers $watch 1) }
  Send-DirectPrint $Printer
  return Get-PrintVerdict (Read-PrintAnswers $watch 3)
}

function Test-BrowserPrint([string]$Browser, [string]$Way, [string]$Printer) {
  $server = Start-ProbeServer
  $userData = ''
  try {
    Write-Host '正在打開瀏覽器，請等一下，先不要按鍵盤。'
    $userData = Start-ProbeBrowser $Browser ($server.Base + 'print.html?' + $Way) $Printer
    $ready = Wait-PageResult $server 60
    if (-not $ready -or $ready.step -ne 'ready') { return '不通過：瀏覽器 60 秒內沒有打開測試頁' }
    $watch = [Diagnostics.Stopwatch]::StartNew()
    $verdict = Get-PrintVerdict (Read-PrintAnswers $watch 3)
    # 列印的視窗還開著時，網頁不會回報印完。
    $printed = Wait-PageResult $server 5
    if (-not $printed -or $printed.step -ne 'printed') { $verdict += '；網頁沒有回報印完，可能有視窗卡著' }
    return $verdict
  } finally {
    Close-Probe $server $userData
  }
}

function Invoke-PrintStep([string]$Label, [string]$Paper, [string]$StartKey, [scriptblock]$Action) {
  Write-Host ''
  if ($StartKey) { $answer = Read-Choice "【$Label】會印 $Paper 張。輸入 $StartKey 再按 Enter 才會印，直接按 Enter 跳過" @('', $StartKey) }
  else { $answer = Read-Choice "【$Label】會印 $Paper 張。按 Enter 開始，輸入 S 跳過" @('', 'S') }
  if ($answer -ne $StartKey) { Add-Line "${Label}：跳過"; return }
  try { $verdict = & $Action } catch {
    if ($_.Exception.Message -eq $script:NoAnswer) { $verdict = "沒有結果：$script:NoAnswer" }
    else { $verdict = Protect-Text "不通過：出現錯誤，$($_.Exception.Message)" }
  }
  Add-Line "${Label}：$verdict"
}

function Select-Printer {
  $printers = @(Get-Printers)
  if ($printers.Count -eq 0) { return '' }
  Write-Host ''
  Write-Host '要測哪一台印表機？'
  for ($i = 0; $i -lt $printers.Count; $i++) { Write-Host ('  {0}. {1}{2}' -f ($i + 1), $printers[$i].Name, $(if ($printers[$i].Default) { '（預設）' } else { '' })) }
  $choice = Read-Choice '輸入前面的數字' @(1..$printers.Count | ForEach-Object { "$_" })
  return $printers[[int]$choice - 1].Name
}

function Write-PrintTests {
  $defaultBefore = Get-DefaultPrinter
  $printer = Select-Printer
  if (-not $printer) { Add-Line '沒有印表機，跳過'; return }
  Add-Line (Protect-Text "測試的印表機：$printer")
  Invoke-PrintStep $script:Ways.direct '3' '' { Test-DirectPrint $printer $false }
  foreach ($browser in @(@('Chrome', 'chrome.exe'), @('Edge', 'msedge.exe'))) {
    $label = $browser[0] + ' 列印'
    $path = Find-Browser $browser[1]
    if (-not $path) { Add-Line "${label}：這台電腦沒有這個瀏覽器"; continue }
    $way = $browser[0].ToLowerInvariant()
    Invoke-PrintStep $label '3' '' { Test-BrowserPrint $path $way $printer }
  }
  Write-Host ''
  Write-Host '最後一項只給點陣式印表機（有色帶、會發出噠噠聲的）。雷射或噴墨請跳過，不然可能印出很多張亂碼。'
  Invoke-PrintStep $script:Ways.raw '1' 'P' { Test-DirectPrint $printer $true }
  # 有些 Windows 會自己把最近用過的印表機改成預設，這會影響其他程式，要提醒。
  $defaultAfter = Get-DefaultPrinter
  if ($defaultAfter -ne $defaultBefore) { Add-Line (Protect-Text "注意：Windows 的預設印表機從「$defaultBefore」變成「$defaultAfter」，請改回來") }
}

# ---- 讀卡元件 ----

function Test-LocalPort([int]$Port) {
  $client = New-Object Net.Sockets.TcpClient
  try {
    $pending = $client.BeginConnect('127.0.0.1', $Port, $null, $null)
    if (-not $pending.AsyncWaitHandle.WaitOne(1500)) { return $false }
    $client.EndConnect($pending)
    return $true
  } catch { return $false } finally { $client.Close() }
}

function Get-ReachText($Value) {
  switch ("$Value") {
    'reached' { return '連得到' }
    'timeout' { return '連不到（等太久沒有回應）' }
    'failed' { return '連不到（被瀏覽器擋下，或憑證不受信任）' }
    default { return '沒有結果' }
  }
}

# 網頁讀 6.0 的回應：連得到卻讀不到，多半是 6.0 只准名單上的網站讀。
function Get-ApiText($Result) {
  switch ("$($Result.console6Api)") {
    'reached' { return '讀得到' }
    'unexpected' { return '讀得到，但格式和規格不同' }
    default { if ($Result.console6 -eq 'reached') { return '讀不到（6.0 的允許名單可能還沒加這個網站，正式使用前要加）' }; return '讀不到' }
  }
}

# 官方文件用這個名稱連健保卡網路服務元件；要先確定它指到這台電腦，才不會連到外面去。
function Test-ServiceName {
  try { $addresses = @([Net.Dns]::GetHostAddresses('iccert.nhi.gov.tw')) } catch { return $false }
  return $addresses.Count -gt 0 -and @($addresses | Where-Object { -not [Net.IPAddress]::IsLoopback($_) }).Count -eq 0
}

function Test-BrowserCard([string]$Browser, [bool]$ServiceName) {
  $server = Start-ProbeServer
  $userData = ''
  try {
    $userData = Start-ProbeBrowser $Browser ($server.Base + 'card.html' + $(if ($ServiceName) { '?name' })) ''
    return Wait-PageResult $server 60
  } finally {
    Close-Probe $server $userData
  }
}

function Write-CardTests {
  $console6 = Test-LocalPort 5066
  $service = Test-LocalPort 7777
  $serviceName = $service -and (Test-ServiceName)
  $installed = Test-Console6Installed
  Add-Line ('控制軟體 6.0（5066）：' + $(if ($console6) { '執行中' } elseif ($installed) { '有裝，但沒有在執行' } else { '沒有' }))
  Add-Line ('健保卡網路服務元件（7777）：' + $(if ($service) { '執行中' } else { '沒有，或沒有在執行' }))
  foreach ($browser in @(@('Chrome', 'chrome.exe'), @('Edge', 'msedge.exe'))) {
    $path = Find-Browser $browser[1]
    if (-not $path) { Add-Line "$($browser[0])：這台電腦沒有這個瀏覽器"; continue }
    if (-not ($console6 -or $service)) { Add-Line "$($browser[0])：沒有元件可以連，沒有測"; continue }
    Write-Host "正在用 $($browser[0]) 測試，請等一下，先不要按鍵盤。"
    try { $result = Test-BrowserCard $path $serviceName } catch { $result = $null }
    if (-not $result) { Add-Line "$($browser[0])：瀏覽器 60 秒內沒有回報結果"; continue }
    if ($console6) { Add-Line ('{0} 連 6.0：{1}；網頁讀取回應：{2}' -f $browser[0], (Get-ReachText $result.console6), (Get-ApiText $result)) }
    if ($service) {
      Add-Line ('{0} 連健保卡網路服務元件：官方網址 {1}；localhost {2}' -f $browser[0],
        $(if ($serviceName) { Get-ReachText $result.cardServiceName } else { '沒有指到這台電腦，沒有測' }), (Get-ReachText $result.cardService))
    }
  }
  Add-Line '（這裡是從這台電腦自己開的網頁連；正式的畫面從主機開，新版瀏覽器還會另外問要不要允許）'
}

# ---- 主流程 ----

function Invoke-Probe {
  if ($PSVersionTable.PSVersion.Major -lt 3) { Write-Host "這台電腦的 PowerShell 是 $($PSVersionTable.PSVersion)，太舊，不能測。請拍下這一行。"; return }
  try { $Host.UI.RawUI.WindowTitle = $script:WindowTitle } catch { }
  if (-not $script:ResultPath) { $script:ResultPath = Join-Path $script:Here ('result-{0:yyyyMMdd-HHmmss}.txt' -f (Get-Date)) }

  Write-Host '這支程式不安裝東西、不改設定、不讀健保卡，印的都是虛構資料。'
  Write-Host '請在沒有病人、沒有別的東西在印的時候執行。'
  $mode = '2'
  if (-not $InventoryOnly) { $mode = Read-Choice '輸入 1 全部測；輸入 2 只列出設備、不列印' @('1', '2') }

  Add-Line ('實機測試結果｜{0:yyyy-MM-dd HH:mm}' -f (Get-Date))
  Invoke-Section '電腦' { Write-Computer }
  Invoke-Section '印表機' { Write-Printers }
  Invoke-Section '讀卡機與連接埠' { Write-Readers }
  Invoke-Section '健保署的讀卡軟體' { Write-CardSoftware }
  Invoke-Section '造字檔' { Write-EudcFiles }
  Invoke-Section '讀卡元件（只試連線，沒有讀卡）' { Write-CardTests }
  if ($mode -eq '1') { Invoke-Section '列印' { Write-PrintTests } }
  Add-Line ''
  Add-Line '== 測完了 =='
  Write-Host "結果存在：$script:ResultPath"
  Write-Host '交出去之前先看一遍，印表機名稱裡如果有院所或人的名字，請刪掉。'
}

# 測試用 . 載入時只拿函式，不執行。
$script:ResultPath = $ResultPath
if ($MyInvocation.InvocationName -ne '.') { Invoke-Probe }
