@{
    Source = @{
        Revision = '6d51ffceafbf240145619af4c92408a6e54b7924'
        Url = 'https://codeload.github.com/RVC-Boss/GPT-SoVITS/zip/6d51ffceafbf240145619af4c92408a6e54b7924'
        Sha256 = 'f080219a0f53c5c6b680fd319a5fa570ff5d4065517e41f28151fa2d47267aef'
    }
    Uv = @{
        Url = 'https://github.com/astral-sh/uv/releases/download/0.13.10/uv-x86_64-pc-windows-msvc.zip'
        Sha256 = '297b3881fe1adfb922becc2c1613202abb41dc83ea5ff43d472aa087ca1f8683'
    }
    Python = '3.12.16'
    Ffmpeg = @{
        Url = 'https://github.com/GyanD/codexffmpeg/releases/download/9.1/ffmpeg-9.1-essentials_build.zip'
        Sha256 = 'b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd'
    }
    Rocm = @{
        IndexUrl = 'https://stable.repo.amd.com/rocm/whl-next/'
        Packages = @(
            'torch[device-gfx1103]==2.15.0+rocm10.2.0'
            'torchvision[device-gfx1103]==0.29.2+rocm10.2.0'
            'torchaudio==2.11.1+rocm10.2.0'
        )
    }
    # Inference packages for the v2 model, using Windows wheels where possible.
    Requirements = @(
        'setuptools==80.9.0'
        'numpy==1.26.4'
        'scipy<2'
        'matplotlib>=3.8,<4'
        'librosa==0.10.2'
        'soundfile>=0.12,<1'
        'resampy==0.4.3'
        'pytorch-lightning>=2.4,<3'
        'torchmetrics<=1.5'
        'ffmpeg-python==0.2.0'
        'onnxruntime==1.23.2'
        'tqdm>=4,<5'
        'rich>=13,<15'
        'cn2an>=0.5,<1'
        'pypinyin>=0.53,<1'
        'pyopenjtalk-plus==0.4.1.post10'
        'g2p_en==2.1.0'
        'nltk==3.9.2'
        'sentencepiece>=0.2,<1'
        'transformers>=4.51,<5'
        'peft>=0.15,<0.18'
        'PyYAML>=6,<7'
        'jieba==0.42.1'
        'split-lang==2.1.1'
        'fast-langdetect==1.2.0'
        'wordsegment==1.3.1'
        'rotary-embedding-torch>=0.6,<1'
        'ToJyutping==3.2.0'
        'g2pk2==0.0.3'
        'python-mecab-ko==1.3.7'
        'python-mecab-ko-dic==2.1.1.post2'
        'ko_pron==1.3'
        'opencc==1.4.2'
        'fastapi>=0.115.2,<1'
        'python-multipart>=0.0.20,<1'
        'uvicorn>=0.34,<1'
        'x-transformers>=2,<3'
        'pydantic>=2.9,<=2.10.6'
    )
    G2pw = @{
        Url = 'https://huggingface.co/XXXXRT/GPT-SoVITS-Pretrained/resolve/0c47645e02a7bc3688d7b263b0042c81e3cd82cd/G2PWModel.zip'
        Sha256 = '46292be0374a49308069233cd5c147ae4c41806558e4781a2467a31a4d8099da'
        Root = 'G2PWModel'
        Path = 'GPT_SoVITS/text/G2PWModel'
        Marker = 'g2pW.onnx'
    }
    Nltk = @{
        Url = 'https://huggingface.co/XXXXRT/GPT-SoVITS-Pretrained/resolve/0c47645e02a7bc3688d7b263b0042c81e3cd82cd/nltk_data.zip'
        Sha256 = 'eb3ec26ace3f9ccbb08a6d333e26f0941c47e230ece0717dc992bdb7e99808dd'
        Root = 'nltk_data'
        Path = 'runtime/nltk_data'
        Marker = 'corpora/cmudict.zip'
    }
    Models = @(
        @{
            Path = 'GPT_SoVITS/pretrained_models/chinese-hubert-base/config.json'
            Url = 'https://huggingface.co/lj1995/GPT-SoVITS/resolve/8f8857563c040d542de108a2c18b0425abd6c9c5/chinese-hubert-base/config.json'
            Sha256 = 'c3e5060a1277e0f078cc6be9da4528a605dba6ece93018981fe2c820e5c7b103'
        }
        @{
            Path = 'GPT_SoVITS/pretrained_models/chinese-hubert-base/preprocessor_config.json'
            Url = 'https://huggingface.co/lj1995/GPT-SoVITS/resolve/8f8857563c040d542de108a2c18b0425abd6c9c5/chinese-hubert-base/preprocessor_config.json'
            Sha256 = 'dcd684124d06722947939d41ea6ae58dbf10968c60a11a29f23ddc602c64a29b'
        }
        @{
            Path = 'GPT_SoVITS/pretrained_models/chinese-hubert-base/pytorch_model.bin'
            Url = 'https://huggingface.co/lj1995/GPT-SoVITS/resolve/8f8857563c040d542de108a2c18b0425abd6c9c5/chinese-hubert-base/pytorch_model.bin'
            Sha256 = '24164f129c66499d1346e2aa55f183250c223161ec2770c0da3d3b08cf432d3c'
        }
        @{
            Path = 'GPT_SoVITS/pretrained_models/chinese-roberta-wwm-ext-large/config.json'
            Url = 'https://huggingface.co/lj1995/GPT-SoVITS/resolve/8f8857563c040d542de108a2c18b0425abd6c9c5/chinese-roberta-wwm-ext-large/config.json'
            Sha256 = '3d57de2fd7e80d0e5c8ff194f0bbb6baa10df7e43fc262a0cc71298a78b0a3e5'
        }
        @{
            Path = 'GPT_SoVITS/pretrained_models/chinese-roberta-wwm-ext-large/tokenizer.json'
            Url = 'https://huggingface.co/lj1995/GPT-SoVITS/resolve/8f8857563c040d542de108a2c18b0425abd6c9c5/chinese-roberta-wwm-ext-large/tokenizer.json'
            Sha256 = '173796956820ea27bd14f76bf28162607ff4254807e2948253eb5b46f5bb643b'
        }
        @{
            Path = 'GPT_SoVITS/pretrained_models/chinese-roberta-wwm-ext-large/pytorch_model.bin'
            Url = 'https://huggingface.co/lj1995/GPT-SoVITS/resolve/8f8857563c040d542de108a2c18b0425abd6c9c5/chinese-roberta-wwm-ext-large/pytorch_model.bin'
            Sha256 = 'e53a693acc59ace251d143d068096ae0d7b79e4b1b503fa84c9dcf576448c1d8'
        }
        @{
            Path = 'GPT_SoVITS/pretrained_models/gsv-v2final-pretrained/s1bert25hz-5kh-longer-epoch=12-step=369668.ckpt'
            Url = 'https://huggingface.co/lj1995/GPT-SoVITS/resolve/8f8857563c040d542de108a2c18b0425abd6c9c5/gsv-v2final-pretrained/s1bert25hz-5kh-longer-epoch=12-step=369668.ckpt'
            Sha256 = '732f94e63b148066e24c7f9d2637f3374083e637635f07fbdb695dee20ddbe1f'
        }
        @{
            Path = 'GPT_SoVITS/pretrained_models/gsv-v2final-pretrained/s2G2333k.pth'
            Url = 'https://huggingface.co/lj1995/GPT-SoVITS/resolve/8f8857563c040d542de108a2c18b0425abd6c9c5/gsv-v2final-pretrained/s2G2333k.pth'
            Sha256 = '924fdccaa3c574bf139c25c9759aa1ed3b3f99e19a7c529ee996c2bc17663695'
        }
        @{
            Path = 'GPT_SoVITS/pretrained_models/fast_langdetect/lid.176.bin'
            Url = 'https://github.com/LlmKira/fast-langdetect/releases/download/models-v1/lid.176.bin'
            Sha256 = '7e69ec5451bc261cc7844e49e4792a85d7f09c06789ec800fc4a44aec362764e'
        }
    )
}
