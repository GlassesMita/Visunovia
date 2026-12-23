using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Threading;

// Windows x64. Media Foundation decodes WAV/MP3 files or seekable assets to PCM.
// XAudio2 owns the playback thread. A music voice and several effects can overlap.
internal sealed unsafe class Sound : IDisposable
{
    const uint AudioStream = 0xfffffffd; // MF_SOURCE_READER_FIRST_AUDIO_STREAM
    readonly bool testing;
    readonly Func<string, byte[]>? readAsset;
    readonly Func<string, Stream>? openAsset;
    readonly List<Clip> effects = new();
    // Only the playback thread rents and returns workers. At most one for
    // music and eight for concurrent effects, created as needed.
    readonly Stack<DecoderWorker> idle = new();
    internal int SceneClipCount => effects.Count;
    internal int LiveVoices { get { lock (levelGate) return liveVoices.Count; } }
    // A clip may still be decoding, or its source voice may already have been
    // destroyed. Only the workers publish live voices under this lock.
    readonly object levelGate = new();
    readonly List<Clip> liveVoices = new();
    float musicGain = 1, effectsGain = 1, voiceGain = 1;
    Clip? music;
    nint engine, master;
    bool com, media;
    int validatedClips;
    public int ValidatedClips => Volatile.Read(ref validatedClips);

    [DllImport("ole32")] static extern int CoInitializeEx(nint reserved, uint flags);
    [DllImport("ole32")] static extern void CoUninitialize();
    [DllImport("ole32")] static extern void CoTaskMemFree(nint address);
    [DllImport("mfplat")] static extern int MFStartup(uint version, uint flags);
    [DllImport("mfplat")] static extern int MFShutdown();
    [DllImport("mfplat")] static extern int MFCreateMediaType(out nint mediaType);
    [DllImport("mfplat")] static extern int MFCreateWaveFormatExFromMFMediaType(nint mediaType, out nint format, out uint size, uint flags);
    [DllImport("mfreadwrite")] static extern int MFCreateSourceReaderFromURL(char* path, nint attributes, out nint reader);
    [DllImport("mfplat")] static extern int MFCreateMFByteStreamOnStream(nint stream, out nint byteStream);
    [DllImport("mfreadwrite")] static extern int MFCreateSourceReaderFromByteStream(nint byteStream, nint attributes, out nint reader);
    [DllImport("xaudio2_9")] static extern int XAudio2Create(out nint engine, uint flags, uint processor);

    [StructLayout(LayoutKind.Sequential, Pack = 1)]
    struct AudioBuffer
    {
        public uint Flags, Bytes;
        public nint Data;
        public uint Begin, Length, LoopStart, LoopLength, LoopCount;
        public nint Context;
    }

    [StructLayout(LayoutKind.Sequential, Pack = 1)]
    struct VoiceState { public nint Context; public uint Queued; public ulong Played; }

    static nint Slot(nint p, int i) => (*(nint**)p)[i];
    static void Release(nint p)
    {
        if (p != 0) ((delegate* unmanaged[Stdcall]<nint, uint>)Slot(p, 2))(p);
    }
    static void DestroyVoice(nint p)
    {
        if (p != 0) ((delegate* unmanaged[Stdcall]<nint, void>)Slot(p, 18))(p);
    }
    static void Check(int result, string name)
    {
        if (result < 0) throw new InvalidOperationException($"{name} failed (HRESULT 0x{result:X8})");
    }

    public Sound(bool testing, Func<string, byte[]>? readAsset = null, Func<string, Stream>? openAsset = null)
    {
        this.testing = testing;
        this.readAsset = readAsset;
        this.openAsset = openAsset;
        try
        {
            int hr = CoInitializeEx(0, 2);
            com = hr >= 0;
            if (hr != unchecked((int)0x80010106)) Check(hr, "CoInitializeEx");
            Check(MFStartup(0x20070, 1), "MFStartup");
            media = true;
            Check(XAudio2Create(out engine, 0, 1), "XAudio2Create");
            nint output = 0;
            Check(((delegate* unmanaged[Stdcall]<nint, nint*, uint, uint, uint, nint, nint, int, int>)Slot(engine, 7))
                (engine, &output, 0, 0, 0, 0, 0, 6), "CreateMasteringVoice");
            master = output;
        }
        catch (Exception e)
        {
            // Windows N may lack Media Foundation. No sound card still permits a decode check.
            Console.Error.WriteLine("Audio unavailable: " + e.Message);
        }
    }

    public void SetLevels(int master, int music, int effects, int voice)
    {
        int level = Math.Clamp(master, 0, 100);
        lock (levelGate)
        {
            musicGain = level * Math.Clamp(music, 0, 100) / 10000f;
            effectsGain = level * Math.Clamp(effects, 0, 100) / 10000f;
            voiceGain = level * Math.Clamp(voice, 0, 100) / 10000f;
            foreach (var clip in liveVoices)
            {
                int hr = clip.ApplyVolume();
                if (hr < 0) Console.Error.WriteLine($"Audio failed to set volume (HRESULT 0x{hr:X8})");
            }
        }
    }

    static void SetGuid(nint attributes, Guid key, Guid value) =>
        Check(((delegate* unmanaged[Stdcall]<nint, Guid*, Guid*, int>)Slot(attributes, 24))
            (attributes, &key, &value), "IMFAttributes.SetGUID");

    // Legacy readers transfer ownership of a fresh byte array. Avoid making a
    // second unmanaged copy and clear the original as soon as the clip ends.
    sealed class EncodedAudio : MemoryStream
    {
        readonly byte[] bytes;
        public EncodedAudio(byte[] data) : base(data, writable: false) => bytes = data;

        protected override void Dispose(bool disposing)
        {
            if (disposing) CryptographicOperations.ZeroMemory(bytes);
            base.Dispose(disposing);
        }
    }

    // Our anonymous IStream has no extension. Let MF select its MP3 handler
    // directly. Probing an untyped MP3 retained two event handles per open
    // even after releasing the reader and closing the backing stream.
    static void HintMp3(nint stream)
    {
        var iid = new Guid("2cd2d921-c447-44a7-a13c-4adabfc247e3"); // IMFAttributes
        nint attributes = 0;
        if (((delegate* unmanaged[Stdcall]<nint,Guid*,nint*,int>)Slot(stream,0))
            (stream,&iid,&attributes) < 0) return; // Older adapters may only support sniffing.
        try
        {
            var mime = new Guid("fc358289-3cb6-460c-a424-b6681260375a"); // MF_BYTESTREAM_CONTENT_TYPE
            var set = (delegate* unmanaged[Stdcall]<nint,Guid*,char*,int>)Slot(attributes,25);
            fixed (char* text = "audio/mpeg") Check(set(attributes,&mime,text), "Audio MIME");
        }
        finally { Release(attributes); }
    }

    // The clip owns these three outputs even when format negotiation fails.
    void OpenReader(string file, out nint reader, out nint format, out nint stream)
    {
        nint byteStream = 0, mediaType = 0, actual = 0;
        reader = format = stream = 0;
        try
        {
            if (openAsset != null || readAsset != null)
            {
                // Create takes ownership of the stream even if COM setup fails.
                stream = AssetComStream.Create(openAsset != null ? openAsset(file) : new EncodedAudio(readAsset!(file)));
                Check(MFCreateMFByteStreamOnStream(stream, out byteStream), "MFCreateMFByteStreamOnStream");
                if (file.EndsWith(".mp3", StringComparison.OrdinalIgnoreCase)) HintMp3(byteStream);
                Check(MFCreateSourceReaderFromByteStream(byteStream, 0, out reader), "MFCreateSourceReaderFromByteStream");
            }
            else
            {
                fixed (char* path = file)
                    Check(MFCreateSourceReaderFromURL(path, 0, out reader), "MFCreateSourceReaderFromURL");
            }
            // Select only sound. MP3 files may also have an embedded album cover.
            var select = (delegate* unmanaged[Stdcall]<nint, uint, int, int>)Slot(reader, 4);
            Check(select(reader, 0xfffffffe, 0), "Deselect streams");
            Check(select(reader, AudioStream, 1), "Select audio");
            Check(MFCreateMediaType(out mediaType), "MFCreateMediaType");
            SetGuid(mediaType, new Guid("48eba18e-f8c9-4687-bf11-0a74c9f96a8f"), new Guid("73647561-0000-0010-8000-00aa00389b71"));
            SetGuid(mediaType, new Guid("f7e34c9a-42e8-4714-b74b-cb29d72c35e5"), new Guid("00000001-0000-0010-8000-00aa00389b71"));
            Check(((delegate* unmanaged[Stdcall]<nint, uint, nint, nint, int>)Slot(reader, 7))
                (reader, AudioStream, 0, mediaType), "Select PCM");
            Check(((delegate* unmanaged[Stdcall]<nint, uint, nint*, int>)Slot(reader, 6))
                (reader, AudioStream, &actual), "GetCurrentMediaType");
            Check(MFCreateWaveFormatExFromMFMediaType(actual, out format, out uint formatSize, 0), "PCM format");
            if (formatSize < 16 || *(uint*)(format + 8) == 0) throw new InvalidDataException("Invalid PCM header");
        }
        finally { Release(actual); Release(mediaType); Release(byteStream); }
    }

    // Reuse threads, never audio objects. Per-clip thread creation used to
    // leave OS thread handles awaiting the next managed collection.
    sealed class DecoderWorker : IDisposable
    {
        readonly Thread thread;
        Clip? pending;
        bool stopping;
        public DecoderWorker()
        {
            thread = new Thread(Loop) { Name = "Audio stream", IsBackground = true };
            thread.Start();
        }

        public void Start(Clip clip)
        {
            lock (this)
            {
                pending = clip;
                Monitor.Pulse(this);
            }
        }

        public bool Finished { get { lock (this) return pending == null; } }
        public void Wait()
        {
            lock (this) while (pending != null) Monitor.Wait(this);
        }

        void Loop()
        {
            while (true)
            {
                lock (this)
                {
                    while (pending == null && !stopping) Monitor.Wait(this);
                    if (stopping) return;
                }
                try { pending!.Run(); }
                finally
                {
                    lock (this)
                    {
                        pending = null;
                        Monitor.Pulse(this);
                    }
                }
            }
        }

        public void Dispose()
        {
            lock (this)
            {
                stopping = true;
                Monitor.Pulse(this);
            }
            thread.Join();
        }
    }

    // Each clip owns its decoder, storage and source voice on one MTA thread.
    sealed class Clip : IDisposable
    {
        const int Slots = 4;
        readonly Sound owner;
        readonly string path;
        readonly bool isMusic, isSpeech, repeat;
        readonly float volume;
        DecoderWorker? worker;
        readonly ManualResetEventSlim cancel = new(false);
        readonly ManualResetEventSlim primed = new(false);
        Exception? failure;
        nint voice;
        byte* ring;
        int align, stride, pending, next;
        long submitted, bytes, rewinds;
        bool sentEnd;
        public bool Finished => worker == null || worker.Finished;

        public Clip(Sound owner, string path, bool isMusic, bool isSpeech, bool repeat, float volume)
        {
            this.owner = owner;
            this.path = path;
            this.isMusic = isMusic;
            this.isSpeech = isSpeech;
            this.repeat = repeat;
            this.volume = volume;
        }

        public void Start()
        {
            worker = owner.idle.TryPop(out var spare) ? spare : new DecoderWorker();
            worker.Start(this);
            if (!owner.testing) return;
            primed.Wait();
            if (failure != null) throw new InvalidOperationException("Audio validation failed", failure);
        }

        public void RequestStop() => cancel.Set();

        public void Dispose()
        {
            RequestStop();
            if (worker != null)
            {
                worker.Wait();
                owner.idle.Push(worker);
                worker = null;
            }
            cancel.Dispose();
            primed.Dispose();
        }

        VoiceState State()
        {
            VoiceState state = default;
            ((delegate* unmanaged[Stdcall]<nint, VoiceState*, uint, void>)Slot(voice, 25))(voice, &state, 0);
            return state;
        }

        // XAudio2 resets SamplesPlayed when an END_OF_STREAM buffer completes.
        // A drained one-shot has played every frame we submitted, even if it was
        // shorter than a single polling interval.
        ulong Progress(VoiceState state) =>
            state.Queued == 0 && sentEnd ? (ulong)(bytes / align) : state.Played;

        internal void Run()
        {
            int hr = CoInitializeEx(0, 0);
            nint reader = 0, format = 0, stream = 0;
            try
            {
                Check(hr, "Audio worker CoInitializeEx");
                if (cancel.IsSet) return;
                owner.OpenReader(path, out reader, out format, out stream);
                if (cancel.IsSet) return;
                Prepare(format);
                Stream(reader);
            }
            catch (Exception e)
            {
                failure = e;
                try { Console.Error.WriteLine($"Audio failed for {path}: {e.Message}"); }
                catch (IOException) { }
            }
            finally
            {
                // Wait for any in-flight SetVolume before freeing this voice.
                // Never hold the lock while waiting for XAudio2 or a worker.
                if (voice != 0) lock (owner.levelGate) owner.liveVoices.Remove(this);
                // DestroyVoice waits for XAudio2 to stop using the PCM buffers.
                if (owner.testing && voice != 0)
                {
                    var state = State();
                    try { Console.WriteLine($"XAudio2 stats {Path.GetFileName(path)}: decoded={bytes} queued={state.Queued} frames={Progress(state)} buffers={submitted} rewinds={rewinds}"); }
                    catch (IOException e) { failure ??= e; }
                }
                DestroyVoice(voice);
                if (ring != null)
                {
                    CryptographicOperations.ZeroMemory(new Span<byte>(ring, Slots * stride));
                    NativeMemory.Free(ring);
                }
                CoTaskMemFree(format);
                Release(reader);
                if (stream != 0)
                {
                    // MF can retain clones after reader release. Revoke their
                    // backing storage while our own COM reference is still live.
                    try { AssetComStream.Close(stream); }
                    finally { Release(stream); }
                }
                if (hr >= 0) CoUninitialize();
                primed.Set();
            }
        }

        void Prepare(nint format)
        {
            // WAVEFORMATEX.nAvgBytesPerSec / nBlockAlign. Four 125 ms slots,
            // capped at 64 KiB each, rounded down to a whole PCM sample frame.
            align = *(ushort*)(format + 12);
            if (align == 0) throw new InvalidDataException("Zero PCM alignment");
            stride = (int)Math.Clamp(*(uint*)(format + 8) / 8, 1024u, 65536u);
            stride = Math.Max(1, stride / align) * align;
            ring = (byte*)NativeMemory.Alloc((nuint)(Slots * stride));
            if (owner.master == 0) return;
            nint source = 0;
            Check(((delegate* unmanaged[Stdcall]<nint, nint*, nint, uint, float, nint, nint, nint, int>)Slot(owner.engine, 5))
                (owner.engine, &source, format, 0, 2f, 0, 0, 0), "CreateSourceVoice");
            voice = source;
            lock (owner.levelGate)
            {
                Check(ApplyVolume(), "IXAudio2Voice.SetVolume");
                owner.liveVoices.Add(this);
            }
        }

        // Always scale the authored clip gain, including when unmuting a loop.
        public int ApplyVolume() =>
            ((delegate* unmanaged[Stdcall]<nint, float, uint, int>)Slot(voice, 12))
                (voice, volume * (isMusic ? owner.musicGain : isSpeech ? owner.voiceGain : owner.effectsGain), 0);

        void Stream(nint reader)
        {
            var read = (delegate* unmanaged[Stdcall]<nint, uint, uint, nint, uint*, nint, nint*, int>)Slot(reader, 9);
            long beforePass = 0;
            Guid timeFormat = Guid.Empty;
            long* zero = stackalloc long[3] { 20, 0, 0 }; // PROPVARIANT, VT_I8 = zero ticks
            while (!cancel.IsSet)
            {
                nint sample = 0;
                uint flags = 0;
                try
                {
                    Check(read(reader, AudioStream, 0, 0, &flags, 0, &sample), "ReadSample");
                    if ((flags & 0x21) != 0) throw new InvalidDataException("Stream error or PCM format change");
                    if (sample != 0 && !Append(sample)) return;
                }
                finally { Release(sample); }
                if ((flags & 2) == 0) continue;
                if (bytes == beforePass) throw new InvalidDataException("No PCM samples");
                if (!repeat || submitted == 0)
                {
                    // Tiny loops fit in a single XAudio2 buffer and never need a seek.
                    if (!Submit(true)) return;
                    if (repeat) cancel.Wait();
                    else while (State().Queued != 0 && !cancel.Wait(10)) { }
                    return;
                }

                // Preserve the tail of the partial slot. The next pass fills the
                // remaining part, so XAudio2 need not stop between loop iterations.
                Check(((delegate* unmanaged[Stdcall]<nint, Guid*, long*, int>)Slot(reader, 8))
                    (reader, &timeFormat, zero), "Rewind");
                beforePass = bytes;
                rewinds++;
            }
        }

        bool Append(nint sample)
        {
            nint buffer = 0;
            try
            {
                Check(((delegate* unmanaged[Stdcall]<nint, nint*, int>)Slot(sample, 41))(sample, &buffer),
                    "ConvertToContiguousBuffer");
                byte* data = null;
                int size = 0;
                Check(((delegate* unmanaged[Stdcall]<nint, byte**, nint, int*, int>)Slot(buffer, 3))
                    (buffer, &data, 0, &size), "IMFMediaBuffer.Lock");
                try
                {
                    while (size > 0)
                    {
                        // Only recycle a slot once its buffer has completely left the FIFO.
                        if (pending == stride && !Submit(false)) return false;
                        if (pending == 0 && voice != 0)
                            while (State().Queued >= Slots)
                                if (cancel.Wait(8)) return false;
                        if (cancel.IsSet) return false;
                        int count = Math.Min(size, stride - pending);
                        Buffer.MemoryCopy(data, ring + next * stride + pending, stride - pending, count);
                        pending += count;
                        bytes += count;
                        size -= count;
                        data += count;
                    }
                    return true;
                }
                finally { ((delegate* unmanaged[Stdcall]<nint, int>)Slot(buffer, 4))(buffer); }
            }
            finally { Release(buffer); }
        }

        bool Submit(bool last)
        {
            if (pending == 0 || pending % align != 0) throw new InvalidDataException("Incomplete PCM data");
            if (voice == 0)
            {
                Console.Error.WriteLine("Decoded only, no audio device");
                return false;
            }
            byte* data = ring + stride * next;
            if (owner.testing) NativeMemory.Clear(data, (nuint)pending);
            var buffer = new AudioBuffer
            {
                Flags = last ? 0x40u : 0, Bytes = (uint)pending, Data = (nint)data,
                LoopCount = last && repeat ? 255u : 0
            };
            Check(((delegate* unmanaged[Stdcall]<nint, AudioBuffer*, nint, int>)Slot(voice, 21))
                (voice, &buffer, 0), "SubmitSourceBuffer");
            next = (next + 1) % Slots;
            pending = 0;
            submitted++;
            sentEnd = last && !repeat;
            if (submitted == 2 || (last && submitted == 1))
            {
                Check(((delegate* unmanaged[Stdcall]<nint, uint, uint, int>)Slot(voice, 19))(voice, 0, 0), "Start");
                if (owner.testing)
                {
                    for (int i = 0; i < 100 && Progress(State()) == 0; i++)
                        if (cancel.Wait(10)) return false;
                    ulong played = Progress(State());
                    if (played == 0) throw new InvalidOperationException("No XAudio2 progress");
                    Console.WriteLine(FormattableString.Invariant($"XAudio2 {Path.GetFileName(path)}: {played} silent frames played, loop={repeat}, gain={volume}"));
                    Console.WriteLine($"PCM ring: {Slots} x {stride} = {Slots * stride} bytes");
                }
                Interlocked.Increment(ref owner.validatedClips);
                primed.Set();
            }
            return true;
        }
    }

    public void Play(string absolutePath, bool isMusic, bool loop, double volume) =>
        PlayClip(absolutePath,isMusic,false,loop,volume);
    public void PlayVoice(string absolutePath,double volume) =>
        PlayClip(absolutePath,false,true,false,volume);

    void PlayClip(string absolutePath,bool isMusic,bool isSpeech,bool loop,double volume)
    {
        if (!media || !Path.IsPathFullyQualified(absolutePath) ||
            (openAsset == null && readAsset == null && !File.Exists(absolutePath)))
        {
            Console.Error.WriteLine("Audio source unavailable: " + absolutePath);
            return;
        }
        for (int i = effects.Count - 1; i >= 0; i--)
        {
            if (!effects[i].Finished) continue;
            effects[i].Dispose();
            effects.RemoveAt(i);
        }
        if (isMusic) StopBgm();
        else if (effects.Count >= 8)
        {
            effects[0].Dispose();
            effects.RemoveAt(0);
        }
        var clip = new Clip(this, absolutePath, isMusic, isSpeech, loop, (float)Math.Clamp(volume, 0, 1));
        try
        {
            clip.Start();
            if (isMusic) music = clip;
            else effects.Add(clip);
        }
        catch { clip.Dispose(); throw; }
    }

    public void StopBgm()
    {
        music?.Dispose();
        music = null;
    }

    public void StopSceneAudio()
    {
        // Wake all decoders before joining any one of them. A playing music
        // voice survives the scene transition and remains owned by StopBgm.
        foreach (var clip in effects) clip.RequestStop();
        foreach (var clip in effects) clip.Dispose();
        effects.Clear();
        if (music?.Finished == true) StopBgm();
    }

    public void Dispose()
    {
        StopBgm();
        StopSceneAudio();
        while (idle.TryPop(out var worker)) worker.Dispose();
        DestroyVoice(master); master = 0;
        Release(engine); engine = 0;
        if (media) { MFShutdown(); media = false; }
        if (com) { CoUninitialize(); com = false; }
    }
}
