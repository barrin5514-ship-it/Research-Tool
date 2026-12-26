# Speech takes one sound file. OCR takes every sampled picture at once, so Windows starts this program only once per video.
param([ValidateSet('speech','ocr')][string]$Mode,[Parameter(Mandatory=$true)][string]$InputPath,[Parameter(ValueFromRemainingArguments=$true)][string[]]$MorePaths)
$ErrorActionPreference='Stop'
# Windows normally writes in an old alphabet, which turns a bullet or an accented letter into a broken character. UTF-8 keeps every letter.
function Write-Utf8([string]$text) { $bytes=(New-Object Text.UTF8Encoding($false)).GetBytes($text); $out=[Console]::OpenStandardOutput(); $out.Write($bytes,0,$bytes.Length); $out.Flush() }
$paths=@($InputPath)+@($MorePaths | Where-Object {$_})
foreach ($path in $paths) { if (-not [IO.Path]::IsPathRooted($path)) { throw 'Absolute local input required' } }
if ($Mode -eq 'speech') {
  Add-Type -AssemblyName System.Speech
  $recognizers=[System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers()
  if (-not $recognizers.Count) { throw 'No installed Windows speech recognizer' }
  $engine=New-Object System.Speech.Recognition.SpeechRecognitionEngine($recognizers[0])
  try {
    $engine.LoadGrammar((New-Object System.Speech.Recognition.DictationGrammar))
    $engine.SetInputToWaveFile($InputPath)
    $segments=@()
    while ($true) {
      try {$result=$engine.Recognize()} catch {
        if ($segments.Count -gt 0 -and $_.Exception.InnerException -is [InvalidOperationException]) {break}
        throw
      }
      if (-not $result) {break}
      $segments+=@{text=$result.Text;confidence=$result.Confidence}
    }
    Write-Utf8 (@{text=($segments.text -join ' ');segments=$segments;provider='Windows System.Speech'} | ConvertTo-Json -Depth 5 -Compress)
  } finally {$engine.Dispose()}
} else {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $null=[Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime]
  $null=[Windows.Graphics.Imaging.BitmapDecoder,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
  $null=[Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime]
  $asTask=([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {$_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'} | Select-Object -First 1)
  function Await-Ocr($operation,[Type]$type) { $task=$asTask.MakeGenericMethod($type).Invoke($null,@($operation));$task.Wait();$task.Result }
  $engine=[Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
  if (-not $engine) {throw 'No installed Windows OCR language'}
  $items=@()
  foreach ($path in $paths) {
    # One unreadable picture is marked as failed; the others are still read.
    try {
      $file=Await-Ocr ([Windows.Storage.StorageFile]::GetFileFromPathAsync($path)) ([Windows.Storage.StorageFile])
      $stream=Await-Ocr ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
      try {
        $decoder=Await-Ocr ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
        $bitmap=Await-Ocr ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
        try {
          $result=Await-Ocr ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
          $items+=@{text=[string]$result.Text;failed=$false}
        } finally {$bitmap.Dispose()}
      } finally {$stream.Dispose()}
    } catch { $items+=@{text='';failed=$true} }
  }
  Write-Utf8 (@{items=@($items);provider='Windows.Media.Ocr'} | ConvertTo-Json -Depth 4 -Compress)
}
