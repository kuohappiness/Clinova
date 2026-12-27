// tools/device-probe 的測試：到實機跑之前，先在 Windows 執行機上用虛擬印表機與假的讀卡元件整套跑一次。
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const TOOL = fileURLToPath(new URL('../tools/device-probe/', import.meta.url));
const read = (name) => readFileSync(join(TOOL, name), 'utf8');
/** 會加印表機與信任憑證，只在用完就丟的 CI 執行機上跑。 */
const onWindowsCi = process.platform === 'win32' && process.env.CI === 'true';

test('probe.ps1 開頭有 BOM，舊版 PowerShell 才認得中文', () => {
  assert.deepEqual([...readFileSync(join(TOOL, 'probe.ps1')).subarray(0, 3)], [0xef, 0xbb, 0xbf]);
});

test('三份文件都標明虛構，表格每一列一樣寬', () => {
  const documents = JSON.parse(read('documents.json'));
  assert.deepEqual(documents.map(({ id }) => id), ['record', 'prescription', 'certificate']);
  const width = (text) => [...text].reduce((sum, char) => sum + (char.codePointAt(0) > 0x7f ? 2 : 1), 0);
  for (const { id, lines } of documents) {
    assert.match(lines[0].text, /虛構/, id);
    const table = lines.filter(({ text }) => /^[+|]/.test(text));
    assert.ok(table.length > 4, id);
    assert.equal(new Set(table.map(({ text }) => width(text))).size, 1, id);
  }
});

test('不會叫起、初始化讀卡元件，也不會改它的設定', () => {
  const source = read('probe.ps1') + read('card.html') + read('start.cmd');
  assert.doesNotMatch(source, /cshis6:\/\/|\/Initial|\/Finalize|\/settings\/|msiexec|Set-ItemProperty|SetDefaultPrinter/i);
  // 送出去的只有回報給自己的那一個 POST，其餘都是 GET。
  assert.equal(read('card.html').match(/method:/g)?.length, 1);
});

/** 準備虛擬印表機與測試憑證，再自動回答問題、把 probe.ps1 整套跑完。 */
const E2E = String.raw`param([string]$Step, [string]$Tool, [string]$Work)
$ErrorActionPreference = 'Stop'
if ($env:CI -ne 'true') { throw '只能在 CI 上跑' }

$pdfPrinter = 'Clinova 測試 PDF'
$rawPrinter = 'Clinova 測試 RAW'
$pdfPath = Join-Path $Work 'printed.pdf'
$rawPath = Join-Path $Work 'raw.bin'

if ($Step -eq 'prepare') {
  foreach ($item in @(@($pdfPrinter, 'Microsoft Print To PDF', $pdfPath), @($rawPrinter, 'Generic / Text Only', $rawPath))) {
    if (-not (Get-PrinterDriver -Name $item[1] -ErrorAction SilentlyContinue)) { Add-PrinterDriver -Name $item[1] }
    # 連接埠是一個檔案：印出來的東西直接存檔，不跳視窗。
    Add-PrinterPort -Name $item[2]
    Add-Printer -Name $item[0] -DriverName $item[1] -PortName $item[2]
  }
  # 預設印表機是另一台，才證明得了瀏覽器用的是選的那一台。
  Get-CimInstance Win32_Printer | Where-Object { $_.Name -eq $rawPrinter } | Invoke-CimMethod -MethodName SetDefaultPrinter | Out-Null

  $password = ConvertTo-SecureString 'test' -AsPlainText -Force # leak-ok: 只給 CI 上臨時產生的憑證用
  foreach ($name in @('localhost', 'iccert.nhi.gov.tw')) {
    $certificate = New-SelfSignedCertificate -DnsName $name -CertStoreLocation 'Cert:\LocalMachine\My'
    [void](Export-PfxCertificate -Cert $certificate -FilePath (Join-Path $Work "$name.pfx") -Password $password)
    $public = Join-Path $Work "$name.cer"
    [void](Export-Certificate -Cert $certificate -FilePath $public)
    [void](Import-Certificate -FilePath $public -CertStoreLocation 'Cert:\LocalMachine\Root')
  }
  # 真的元件安裝時，也是把這個名稱指到自己這台。
  Add-Content -LiteralPath "$env:SystemRoot\System32\drivers\etc\hosts" -Value '127.0.0.1 iccert.nhi.gov.tw'
  exit 0
}

. (Join-Path $Tool 'probe.ps1')

if ($Step -eq 'unit') {
  function Assert-Equal($Actual, $Expected) { if ("$Actual" -cne "$Expected") { throw "預期「$Expected」，實際「$Actual」" } }

  # 每一題答不好都要不通過，並寫出是哪一題。
  $good = @{ Printed = $true; Seconds = 2; Dialog = $false; RightPrinter = $true; Complete = $true; Clear = $true; Aligned = $true; FastEnough = $true; Eudc = '方框' }
  $tail = '（按下到開始印約 2.0 秒；造字：方框）'
  Assert-Equal (Get-PrintVerdict $good) "通過$tail"
  Assert-Equal (Get-PrintVerdict @{ Printed = $false; Dialog = $false; Elsewhere = $false; Late = $false }) '不通過：沒有從選的那一台印出來'
  Assert-Equal (Get-PrintVerdict @{ Printed = $false; Dialog = $true; Elsewhere = $true; Late = $true }) '不通過：沒有從選的那一台印出來、有跳出視窗、從別台印表機印出來'
  Assert-Equal (Get-PrintVerdict @{ Printed = $false; Dialog = $false; Elsewhere = $false; Late = $true }).Substring(0, 5) '沒有結果：'
  foreach ($case in @(@('Dialog', '有跳出視窗'), @('RightPrinter', '從別台印表機印出來'), @('Complete', '張數或內容不完整'), @('Clear', '字看不清楚'), @('Aligned', '表格沒對齊'), @('FastEnough', '太慢'))) {
    $bad = $good.Clone()
    $bad[$case[0]] = -not $bad[$case[0]]
    Assert-Equal (Get-PrintVerdict $bad) ('不通過：' + $case[1] + $tail)
  }

  Assert-Equal (Protect-Text '\\SERVER\Laser') '（網路）\Laser'
  Assert-Equal (Protect-Text 'Laser at 192.0.2.7') 'Laser at （位址）'
  Assert-Equal (Protect-Text '櫃台192.0.2.7') '櫃台（位址）'
  $usersRoot = 'C:\' + 'Users\'
  Assert-Equal (Protect-Text ($usersRoot + 'ab\x.tte')) ($usersRoot + '（已隱去）\x.tte')
  Assert-Equal (Protect-Text ($env:COMPUTERNAME + ' ' + $env:USERNAME)) '（已隱去） （已隱去）'

  # 名稱不對的資料夾不刪。
  $keep = Join-Path $Work 'keep'
  [void](New-Item -ItemType Directory -Path $keep)
  $refused = $false
  try { Stop-ProbeBrowser $keep } catch { $refused = $true }
  Assert-Equal $refused $true
  Assert-Equal (Test-Path -LiteralPath $keep) $true

  # 某一段出錯：寫下來，後面照跑；結果檔寫不進去就換地方，前面的都還在。
  $script:ResultPath = Join-Path $Work 'unit.txt'
  Invoke-Section '會壞的' { throw '故意' }
  Invoke-Section '後面的' { Add-Line '有跑到' }
  Assert-Equal ((Get-Content -LiteralPath $script:ResultPath -Encoding UTF8) -join '/') '/== 會壞的 ==/查不到或沒有測完，這一段出現錯誤：故意//== 後面的 ==/有跑到'
  $script:ResultPath = Join-Path $Work 'no-such-folder\unit.txt'
  Add-Line '換地方'
  Assert-Equal (@(Get-Content -LiteralPath $script:ResultPath -Encoding UTF8)[-2..-1] -join '/') '有跑到/換地方'
  Remove-Item -LiteralPath $script:ResultPath

  # 全形的回答也收；一直答不對就停，不當成有答。
  function Read-Host([string]$Prompt) { return $script:Reply }
  $script:Reply = 'ｙ'
  Assert-Equal (Read-YesNo '問題') $true
  $script:Reply = '?'
  $script:StepRan = $false
  Invoke-Section '沒答' { Invoke-PrintStep '測試' '1' 'P' { $script:StepRan = $true; '通過' } }
  Assert-Equal $script:StepRan $false
  # 快速列印直接按 Enter 是跳過；輸入 P 才印。
  $script:Reply = ''
  Invoke-PrintStep '測試' '1' 'P' { $script:StepRan = $true; '通過' }
  Assert-Equal $script:StepRan $false
  $script:Reply = 'P'
  Invoke-PrintStep '測試' '1' 'P' { $script:StepRan = $true; '通過' }
  Assert-Equal $script:StepRan $true

  # 小伺服器：少了那段隨機的路徑、名單以外的檔、別台電腦連的位址都拿不到東西。
  $server = Start-ProbeServer
  Assert-Equal $server.Listener.LocalEndpoint.Address '127.0.0.1'
  $port = $server.Listener.LocalEndpoint.Port
  foreach ($case in @(@('/print.html', '404'), @("/$($server.Room)/probe.ps1", '404'), @("/$($server.Room)/print.html", '200'))) {
    $client = New-Object Net.Sockets.TcpClient '127.0.0.1', $port
    $bytes = [Text.Encoding]::ASCII.GetBytes("GET $($case[0]) HTTP/1.1" + [char]13 + [char]10 + [char]13 + [char]10)
    $client.GetStream().Write($bytes, 0, $bytes.Length)
    [void](Wait-PageResult $server 1)
    $reply = (New-Object IO.StreamReader $client.GetStream()).ReadLine()
    Assert-Equal $reply.Split(' ')[1] $case[1]
    $client.Close()
  }
  $server.Listener.Stop()
  exit 0
}

$script:ResultPath = Join-Path $Work 'result.txt'
$script:Printed = New-Object System.Collections.Queue
foreach ($name in @('direct', 'chrome', 'edge')) { $script:Printed.Enqueue($name) }

# 等檔案寫完（大小不再變、也沒有人開著），再搬走，下一次才不會看到上一次的。
function Save-Printed([string]$From, [string]$To) {
  $size = -1
  for ($i = 0; $i -lt 60; $i++) {
    Start-Sleep -Milliseconds 500
    if (-not (Test-Path -LiteralPath $From)) { continue }
    $now = (Get-Item -LiteralPath $From).Length
    if ($now -gt 0 -and $now -eq $size) { try { Move-Item -LiteralPath $From -Destination $To -Force; return $true } catch { } }
    $size = $now
  }
  Write-Host "沒有等到 $From"
  Write-Host (Get-ChildItem -LiteralPath $Work | Format-Table Name, Length | Out-String)
  Write-Host (Get-Printer | ForEach-Object { $_; Get-PrintJob -PrinterObject $_ } | Format-List Name, PortName, PrinterStatus, DocumentName, JobStatus, Size | Out-String)
  return $false
}

# 蓋掉 Read-Host：代替坐在電腦前的人回答。
function Read-Host([string]$Prompt) {
  switch -Regex ($Prompt) {
    '^輸入 1 全部測' { return '1' }
    '^輸入前面的數字' {
      $names = @(Get-WmiObject Win32_Printer | ForEach-Object { $_.Name })
      return [string]([array]::IndexOf($names, $pdfPrinter) + 1)
    }
    '^【點陣式快速列印】' { return '' }
    '^【' { return '' }
    '^印表機一開始動' {
      if (Save-Printed $pdfPath (Join-Path $Work ($script:Printed.Dequeue() + '.pdf'))) { return '' }
      return 'N'
    }
    '跳出選印表機' { return 'N' }
    '^處方藥單「造字測試」' { return '2' }
    '(都有印|看得清楚嗎|有對齊嗎|印出來的嗎|可以接受嗎).*\(Y/N\)$' { return 'Y' }
    default { throw "測試不認得的問題：$Prompt" }
  }
}

# 造字檔：這台沒有繁體中文的，登錄一個假的，確認讀得到路徑、大小與日期。
Write-Host ('EUDC: ' + ((Get-ChildItem HKCU:\EUDC | ForEach-Object { $_.PSChildName + '=' + $_.GetValue('SystemDefaultEUDCFont') }) -join ' '))
[IO.File]::WriteAllBytes((Join-Path $Work 'fake.tte'), (New-Object byte[] 1234))
[void](New-Item -Path 'HKCU:\EUDC\950' -Force)
Set-ItemProperty -Path 'HKCU:\EUDC\950' -Name SystemDefaultEUDCFont -Value (Join-Path $Work 'fake.tte')

Send-RawPrint $rawPrinter
$rawCopy = Join-Path $Work 'raw-copy.bin'
if (-not (Save-Printed $rawPath $rawCopy)) { throw '快速列印沒有輸出' }
# 平常用的瀏覽器：另一個設定資料夾，整套跑完還要活著。
$daily = Start-Process -FilePath (Find-Browser 'chrome.exe') -ArgumentList @(('--user-data-dir=' + (Join-Path $Work 'daily')), '--no-first-run', 'about:blank') -PassThru
Invoke-Probe
if ($daily.HasExited) { throw '把平常用的瀏覽器關掉了' }
& taskkill.exe /PID $daily.Id /T /F | Out-Null
Start-Sleep -Seconds 2
Move-Item -LiteralPath $rawCopy -Destination $rawPath -Force
exit 0
`;

const powershell = (work, args) => new Promise((resolve) => {
  const child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(work, 'e2e.ps1'), '-Tool', TOOL, '-Work', work, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });
  child.on('close', (code) => resolve({ code, output }));
});

test('在 Windows 上整套跑一次：三種列印、快速列印與兩種瀏覽器連讀卡元件', { skip: !onWindowsCi && '只在 Windows 的 CI 上跑', timeout: 600_000 }, async (t) => {
  // 換成完整的路徑：CI 的暫存資料夾是 RUNNER~1 這種短檔名，拿來當印表機的連接埠不保險。
  const work = realpathSync.native(mkdtempSync(join(tmpdir(), 'device-probe-')));
  t.after(() => rmSync(work, { recursive: true, force: true }));

  writeFileSync(join(work, 'e2e.ps1'), `\ufeff${E2E}`);
  const prepared = await powershell(work, ['-Step', 'prepare']);
  assert.equal(prepared.code, 0, prepared.output);

  // 假的讀卡元件，憑證都受信任，但 7777 的只發給官方名稱，用 localhost 連要失敗；5066 的狀態只准 Chrome 的網頁讀。
  const requests = [];
  const servers = [[5066, 'localhost'], [7777, 'iccert.nhi.gov.tw']].map(([port, name]) => createServer({ pfx: readFileSync(join(work, `${name}.pfx`)), passphrase: 'test' }, (request, response) => {
    requests.push(`${port} ${request.method} ${request.url}`);
    if (request.url === '/api/common/v1/Status' && !/Edg\//.test(request.headers['user-agent'])) response.setHeader('access-control-allow-origin', request.headers.origin ?? '');
    response.setHeader('content-type', 'application/json');
    response.end('{"statusCode":0}');
  }).listen(port, '127.0.0.1'));
  t.after(() => servers.forEach((server) => { server.closeAllConnections(); server.close(); }));

  const ran = await powershell(work, ['-Step', 'run']);
  assert.equal(ran.code, 0, ran.output);
  const result = readFileSync(join(work, 'result.txt'), 'utf8');
  t.diagnostic(`${ran.output}\n${readdirSync(work).join(' ')}`);

  // 每一段都有測完：出錯會被接住、只寫在結果裡，所以要在這裡擋。
  assert.doesNotMatch(result, /出現錯誤|查不到/);
  assert.match(result, /== 印表機 ==[^=]*Clinova 測試 PDF｜驅動程式 Microsoft Print To PDF/);

  // 列印：從選的那一台印出來（不是預設的那一台），各是一份 3 頁的 PDF。
  for (const label of ['直接送印表機', 'Chrome 列印', 'Edge 列印']) assert.match(result, new RegExp(`${label}：通過（按下到開始印約 [\\d.]+ 秒；造字：方框）\\r?\\n`), label);
  assert.match(result, /點陣式快速列印：跳過/);
  for (const name of ['direct', 'chrome', 'edge']) {
    const pdf = readFileSync(join(work, `${name}.pdf`), 'latin1');
    assert.match(pdf, /^%PDF/, name);
    assert.equal(pdf.match(/\/Type\s*\/Page\b/g)?.length, 3, name);
    // 三張白紙只有幾 KB。
    assert.ok(pdf.length > 50_000, `${name} ${pdf.length}`);
  }

  // 快速列印：送到印表機的內容一個位元組都沒被改。
  const raw = readFileSync(join(work, 'raw.bin'));
  assert.deepEqual([...raw.subarray(0, 4)], [0x1b, 0x40, 0x1c, 0x26]);
  assert.deepEqual([...raw.subarray(-3)], [0x1c, 0x2e, 0x0c]);
  const prescription = JSON.parse(read('documents.json'))[1].lines.map(({ text }) => `${text}\r\n`).join('');
  assert.equal(new TextDecoder('big5').decode(raw.subarray(4, -3)), `列印方式：點陣式快速列印\r\n${prescription}`);

  assert.match(prescription, /造字測試：\[\ue000\ue001\ue002\]/);

  // 讀卡元件：連得到、連不到、讀不到都分得出來，而且只送 GET。
  assert.match(result, /Chrome 連 6\.0：連得到；網頁讀取回應：讀得到\r?\n/);
  assert.match(result, /Edge 連 6\.0：連得到；網頁讀取回應：讀不到（6\.0 的允許名單/);
  for (const browser of ['Chrome', 'Edge']) assert.match(result, new RegExp(`${browser} 連健保卡網路服務元件：官方網址 連得到；localhost 連不到`));
  assert.ok(requests.length >= 6 && requests.every((line) => / GET /.test(line)), requests.join('\n'));

  assert.match(result, /fake\.tte：1,234 位元組，\d{4}-\d\d-\d\d 修改/);

  assert.doesNotMatch(result, /注意：Windows 的預設印表機/);

  // 結果不帶電腦名稱與登入帳號；暫存的瀏覽器設定都刪了。
  for (const secret of [process.env.COMPUTERNAME, process.env.USERNAME]) assert.ok(!result.includes(secret));
  assert.deepEqual(readdirSync(tmpdir()).filter((name) => name.startsWith('clinova-probe-')), []);
});

test('判斷結果、隱去資訊、拒絕刪錯資料夾與小伺服器', { skip: !onWindowsCi && '只在 Windows 的 CI 上跑', timeout: 120_000 }, async (t) => {
  const work = mkdtempSync(join(tmpdir(), 'device-probe-'));
  t.after(() => rmSync(work, { recursive: true, force: true }));
  writeFileSync(join(work, 'e2e.ps1'), `\ufeff${E2E}`);
  const ran = await powershell(work, ['-Step', 'unit']);
  assert.equal(ran.code, 0, ran.output);
});

test('沒有元件時回報「沒有」，不開瀏覽器；雙擊用的 start.cmd 跑得起來', { skip: !onWindowsCi && '只在 Windows 的 CI 上跑', timeout: 120_000 }, (t) => {
  const work = mkdtempSync(join(tmpdir(), 'device-probe-'));
  t.after(() => rmSync(work, { recursive: true, force: true }));
  const path = join(work, 'result.txt');
  const ran = spawnSync('cmd.exe', ['/d', '/c', join(TOOL, 'start.cmd'), '-InventoryOnly', '-ResultPath', path], { input: '\r\n', encoding: 'utf8' });
  const result = readFileSync(path, 'utf8');
  t.diagnostic(result);
  assert.equal(ran.status, 0, ran.stdout + ran.stderr);
  assert.match(result, /Windows：.*版本 \d/);
  assert.doesNotMatch(result, /出現錯誤|查不到/);
  assert.match(result, /控制軟體 6\.0（5066）：沒有/);
  assert.match(result, /Chrome：沒有元件可以連/);
  assert.match(result, /== 測完了 ==/);
  assert.doesNotMatch(result, /== 列印 ==/);
});
