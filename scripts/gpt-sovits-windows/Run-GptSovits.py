import io
import json
import math
import os
from pathlib import Path
import runpy
import subprocess
import sys
import threading
import time
import urllib.request


def select_gpu():
    import torch

    if not torch.version.hip or not torch.cuda.is_available():
        raise RuntimeError("HIP PyTorch could not open a Radeon GPU. Check the AMD graphics driver above.")
    devices = [torch.cuda.get_device_properties(index) for index in range(torch.cuda.device_count())]
    for index, gpu in enumerate(devices):
        if str(getattr(gpu, "gcnArchName", "")).partition(":")[0] != "gfx1103":
            continue
        device = torch.device(f"cuda:{index}")
        samples = torch.ones((64, 64), device=device)
        wave = samples.reshape(1, 1, -1)
        kernel = torch.ones((1, 1, 3), device=device)
        if (samples @ samples)[0, 0].item() != 64 or torch.nn.functional.conv1d(wave, kernel)[0, 0, 0].item() != 3:
            raise RuntimeError("gfx1103 FP32 GPU calculation returned an unexpected result.")
        spectrum = torch.stft(wave.flatten(), 256, window=torch.hann_window(256, device=device), return_complex=True)
        if not math.isfinite(spectrum.abs().sum().item()):
            raise RuntimeError("gfx1103 FFT returned an unexpected result.")
        try:
            half_samples = samples.half()
            use_half = (half_samples @ half_samples)[0, 0].item() == 64
            use_half = use_half and torch.nn.functional.conv1d(wave.half(), kernel.half())[0, 0, 0].item() == 3
        except RuntimeError as error:
            use_half = False
            print(f"FP16 probe failed; GPT-SoVITS will use FP32 on the GPU: {error}", flush=True)
        print(f"ROCm {torch.version.hip}: {gpu.name} (gfx1103), {device}, {'FP16' if use_half else 'FP32'}", flush=True)
        return str(device), use_half
    available = ", ".join(f"{gpu.name} ({getattr(gpu, 'gcnArchName', 'unknown')})" for gpu in devices)
    raise RuntimeError(f"HIP PyTorch did not report a gfx1103 GPU. Devices: {available}")


def load_reference_audio(path):
    import soundfile
    import torch
    from tools.portable_runtime import FFMPEG_EXE

    local_file = Path(path)
    if str(local_file).startswith("\\\\"):
        raise ValueError("Use a local reference audio file.")
    local_file = local_file.resolve(strict=True)
    if str(local_file).startswith("\\\\") or not local_file.is_file():
        raise ValueError("Use a local reference audio file.")
    try:
        with soundfile.SoundFile(local_file) as stream:
            sample_rate = stream.samplerate
            samples = stream.read(sample_rate * 11, dtype="float32", always_2d=True)
    except soundfile.LibsndfileError:
        decoded = subprocess.run(
            [str(FFMPEG_EXE), "-v", "error", "-nostdin", "-protocol_whitelist", "file,pipe", "-i", str(local_file),
             "-map", "0:a:0", "-vn", "-t", "11", "-c:a", "pcm_f32le", "-f", "wav", "pipe:1"],
            check=True, capture_output=True, timeout=25,
        )
        samples, sample_rate = soundfile.read(io.BytesIO(decoded.stdout), dtype="float32", always_2d=True)
    return torch.from_numpy(samples.T.copy()), sample_rate


def report_when_ready(url, started_at):
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    deadline = started_at + 180
    while time.monotonic() < deadline:
        try:
            with opener.open(f"{url}/openapi.json", timeout=2) as response:
                schema = json.load(response)
            if "post" in schema.get("paths", {}).get("/tts", {}):
                elapsed = time.monotonic() - started_at
                print(f"\nGPT-SoVITS is ready at {url}/tts ({elapsed:.1f}s model startup). Keep this window open.", flush=True)
                return
        except (OSError, ValueError):
            pass
        time.sleep(1)
    print("GPT-SoVITS is still starting after three minutes. Check the model-loading output above.", flush=True)


def run_api(project, device, use_half, port):
    import jieba
    import jieba.posseg
    import torchaudio
    import uvicorn
    import yaml
    from KoreanG2p import enable_windows_korean

    # Use Windows wheels for text segmentation and reference decoding. TorchAudio still supplies GPU resampling.
    sys.modules.setdefault("jieba_fast", jieba)
    sys.modules.setdefault("jieba_fast.posseg", jieba.posseg)
    torchaudio.load = load_reference_audio
    enable_windows_korean()

    os.chdir(project)
    sys.path.insert(0, str(project))
    default_config = project / "GPT_SoVITS" / "configs" / "tts_infer.yaml"
    with default_config.open(encoding="utf-8") as stream:
        config = yaml.safe_load(stream)
    config["custom"].update(device=device, is_half=use_half)
    local_config = default_config.with_name("tts_infer.visunovia.yaml")
    with local_config.open("w", encoding="utf-8") as stream:
        yaml.safe_dump(config, stream, allow_unicode=True)

    started_at = time.monotonic()
    api = str(project / "api_v2.py")
    host = "127.0.0.1"
    sys.argv = [api, "-a", host, "-p", str(port), "-c", str(local_config)]
    service = runpy.run_path(api)["APP"]
    service.router.routes[:] = [
        route for route in service.router.routes
        if route.path == "/openapi.json" or (route.path == "/tts" and "POST" in route.methods)
    ]
    threading.Thread(target=report_when_ready, args=(f"http://{host}:{port}", started_at), daemon=True).start()
    uvicorn.run(service, host=host, port=port, workers=1)


if __name__ == "__main__":
    mode, project_arg, port_arg = sys.argv[1:]
    gpu_device, half_precision = select_gpu()
    if mode == "serve":
        run_api(Path(project_arg).resolve(), gpu_device, half_precision, int(port_arg))
