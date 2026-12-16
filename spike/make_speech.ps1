param([string]$Out, [int]$TargetSeconds = 60)
# Synthesises roughly TargetSeconds of clear English speech with the Windows SAPI voice.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
$voice = $synth.GetInstalledVoices() | Where-Object { $_.Enabled } | Select-Object -First 1
if ($voice) { $synth.SelectVoice($voice.VoiceInfo.Name) }
$synth.Rate = -1
$lines = @(
  'Welcome to the Accurova Rhenium browser benchmark.',
  'Today we are testing whether a short interview can be edited entirely inside a web browser.',
  'You open the page, choose your recording, and the tool finds the pauses and removes the filler words.',
  'Captions are styled automatically, and a title card is added at the start.',
  'When the draft looks right, press export and the finished video is saved to your computer.',
  'Nothing is uploaded to a server, and nothing needs to be installed.',
  'The first test measures how quickly frames are decoded, drawn to a canvas, and encoded again.',
  'The second test measures how long it takes to transcribe one minute of speech on this device.',
  'If both tests are fast enough, the full browser only editor is worth building.',
  'Thank you for watching this short test recording.'
)
$synth.SetOutputToWaveFile($Out)
# Repeat the script until the wav is at least the target length.
for ($i = 0; $i -lt 6; $i++) {
  foreach ($line in $lines) {
    $synth.Speak($line)
    $synth.Speak(' ')
  }
  $info = Get-Item $Out
  # WAV header is 44 bytes, 16 kHz mono 16-bit in most default voice outputs; estimate via bytes.
  if ($info.Length -gt ($TargetSeconds * 32000)) { break }
}
$synth.Dispose()
Write-Output "speech: $Out ($((Get-Item $Out).Length) bytes)"
