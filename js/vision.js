const PROX_DIFF_THRESHOLD = 22;
const PROX_HOLD_FRAMES = 3;
const MEMORIZE_WAIT_MS = 2000;
const MEMORIZE_SAMPLES = 4;
const SCAN_COOLDOWN_MS = 2500;

const VisionEngine = {
    model: null,
    stream: null,
    timer: null,
    isProcessing: false,
    isMemorizing: false,
    baselineLuma: null,
    nearStreak: 0,
    lastScanTime: 0,
    canvas: null,
    ctx: null,

    ensureCanvas() {
        if (!this.canvas) {
            this.canvas = document.createElement('canvas');
            this.canvas.width = 48;
            this.canvas.height = 36;
            this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });
        }
    },

    async initCamera(videoEl, onStatus) {
        if (this.stream) {
            this.stream.getTracks().forEach(t => t.stop());
            this.stream = null;
        }
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
            onStatus('Cámara no soportada en este navegador.');
            return false;
        }
        try {
            this.stream = await navigator.mediaDevices.getUserMedia({
                video: { facingMode: { ideal: 'user' }, width: { ideal: 640 }, height: { ideal: 480 } },
                audio: false
            });
            if (videoEl) videoEl.srcObject = this.stream;
            this.baselineLuma = null;
            onStatus('Cámara frontal activa.');
            return true;
        } catch (err) {
            onStatus(`Error cámara frontal (${err && err.message ? err.message : 'permiso denegado'}).`);
            return false;
        }
    },

    async loadModel(onStatus) {
        if (typeof mobilenet === 'undefined') {
            onStatus('No cargó MobileNet. Revisa tu conexión.');
            return false;
        }
        try {
            onStatus('Cargando modelo MobileNet...');
            this.model = await mobilenet.load({ version: 2, alpha: 0.5 });
            onStatus('Listo: mantén el objeto cerca (~2 s) para memorizar.');
            return true;
        } catch (err) {
            onStatus(`Error cargando ML: ${err && err.message ? err.message : err}`);
            return false;
        }
    },

    measureProximity(videoEl) {
        this.ensureCanvas();
        if (!videoEl || videoEl.readyState < 2) return { isNear: false, diff: 0 };

        this.ctx.drawImage(videoEl, 0, 0, this.canvas.width, this.canvas.height);
        const img = this.ctx.getImageData(0, 0, this.canvas.width, this.canvas.height).data;

        let sum = 0;
        let count = 0;
        for (let y = 8; y < 28; y++) {
            for (let x = 12; x < 36; x++) {
                const idx = (y * this.canvas.width + x) * 4;
                sum += 0.299 * img[idx] + 0.587 * img[idx + 1] + 0.114 * img[idx + 2];
                count++;
            }
        }
        const currentLuma = count > 0 ? sum / count : 0;

        if (this.baselineLuma === null) {
            this.baselineLuma = currentLuma;
            return { isNear: false, diff: 0 };
        }

        const diff = Math.abs(currentLuma - this.baselineLuma);
        if (diff < PROX_DIFF_THRESHOLD * 0.6) {
            this.baselineLuma = this.baselineLuma * 0.9 + currentLuma * 0.1;
            return { isNear: false, diff };
        }
        return { isNear: diff >= PROX_DIFF_THRESHOLD, diff };
    },

    async extractEmbedding(videoEl) {
        if (!this.model || !videoEl || videoEl.readyState < 2) return null;
        const activation = this.model.infer(videoEl, true);
        const data = await activation.data();
        activation.dispose();
        return normalizeVector(Array.from(data));
    },

    async captureMemorized(videoEl, onProgress) {
        const samples = [];
        const interval = Math.floor(MEMORIZE_WAIT_MS / MEMORIZE_SAMPLES);

        for (let i = 0; i < MEMORIZE_SAMPLES; i++) {
            const emb = await this.extractEmbedding(videoEl);
            if (emb) samples.push(emb);
            if (onProgress) onProgress(i + 1, MEMORIZE_SAMPLES);
            if (i < MEMORIZE_SAMPLES - 1) {
                await new Promise(r => setTimeout(r, interval));
            }
        }
        return averageNormalizedVectors(samples);
    },

    startLoop(getVideoEl, canRun, onTickUi, onCaptured) {
        this.stopLoop();
        this.timer = setInterval(async () => {
            const videoEl = getVideoEl();
            if (this.isProcessing || this.isMemorizing || !canRun() || !this.model || !this.stream || !videoEl) return;

            this.isProcessing = true;
            try {
                const { isNear, diff } = this.measureProximity(videoEl);
                if (isNear) this.nearStreak++;
                else this.nearStreak = 0;

                if (onTickUi) onTickUi(isNear, diff);

                const now = Date.now();
                if (this.nearStreak >= PROX_HOLD_FRAMES && now - this.lastScanTime > SCAN_COOLDOWN_MS) {
                    this.lastScanTime = now;
                    this.nearStreak = 0;
                    this.isMemorizing = true;

                    const embedding = await this.captureMemorized(videoEl, (step, total) => {
                        if (onTickUi) onTickUi(true, diff, `Memorizando imagen... (${step}/${total})`);
                    });

                    this.isMemorizing = false;
                    if (embedding) {
                        this.baselineLuma = null;
                        onCaptured(embedding);
                    }
                }
            } finally {
                this.isProcessing = false;
            }
        }, 240);
    },

    stopLoop() {
        if (this.timer) {
            clearInterval(this.timer);
            this.timer = null;
        }
        this.nearStreak = 0;
        this.isMemorizing = false;
    }
};