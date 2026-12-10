import { execFile } from 'node:child_process'
import { win32 } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)
export const IDLE_MESSAGE = '模型空闲，可以发送'
export const TEST_MESSAGE = '这是一条 Strata 测试通知'

export function notificationCommand(message, platform = process.platform, systemRoot = process.env.SystemRoot) {
  switch (platform) {
    case 'darwin':
      return ['/usr/bin/osascript', '-e', `display notification ${JSON.stringify(message)} with title "Strata"`]
    case 'linux':
      return ['notify-send', '--app-name=Strata', '--', 'Strata', message]
    case 'win32': {
      const root = systemRoot || 'C:\\Windows'
      const executable = win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
      const text = message.replaceAll("'", "''")
      const script = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$icon = New-Object System.Windows.Forms.NotifyIcon
try {
  $icon.Icon = [System.Drawing.SystemIcons]::Information
  $icon.Visible = $true
  $icon.BalloonTipTitle = 'Strata'
  $icon.BalloonTipText = '${text}'
  $icon.ShowBalloonTip(5000)
  for ($i = 0; $i -lt 30; $i++) {
    [System.Windows.Forms.Application]::DoEvents()
    Start-Sleep -Milliseconds 200
  }
} finally {
  $icon.Dispose()
}
`
      const coded = Buffer.from(script, 'utf16le').toString('base64')
      return [executable, '-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', coded]
    }
    default:
      return undefined
  }
}

export async function notifyDesktop(message, signal) {
  const command = notificationCommand(message)
  if (!command || signal.aborted) return false
  const [file, ...args] = command
  try {
    await run(file, args, { signal, timeout: 18_000, windowsHide: true })
    return true
  } catch {
    return false
  }
}
