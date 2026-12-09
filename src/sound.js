
const FILES = {
    crack1: new URL('./sound/crack1.mp3', import.meta.url).href,
    crack2: new URL('./sound/crack2.mp3', import.meta.url).href,
    shatter: new URL('./sound/shatter.mp3', import.meta.url).href
};

// 直接使用参考项目 build_sounds.py 检测出来的响声位置
const META = {
    crack1: [
        [0.051, 0.131, 0.771],
        [0.223, 0.183, 1.064],
        [3.546, 0.051, 0.256],
        [3.728, 0.063, 0.190],
        [4.130, 0.053, 0.350],
        [4.753, 0.123, 1.089],
        [4.875, 0.063, 0.652]
    ],
    crack2: [
        [1.259, 0.101, 0.409],
        [1.962, 0.128, 0.433],
        [2.132, 0.053, 0.177],
        [2.221, 0.053, 0.555],
        [2.319, 0.053, 0.876],
        [2.389, 0.433, 0.344],
        [3.022, 0.270, 0.284],
        [3.531, 0.457, 0.326]
    ],
    shatter: [
        [0.825, 0.111, 0.431],
        [1.022, 0.203, 0.365],
        [1.718, 0.148, 0.176],
        [1.890, 0.173, 0.256],
        [2.259, 0.061, 0.135],
        [2.379, 0.211, 0.148],
        [2.606, 0.113, 0.179],
        [2.740, 0.063, 1.098],
        [2.835, 0.056, 0.227],
        [4.075, 0.056, 0.267]
    ]
};

export function createSquishySound() {
    let ctx = null;
    let on = true;
    let noiseBuf = null;
    let buffers = {};
    let loading = null;
    let waxOut = null;
    let lastGrain = 0;

    function init() {
        if (ctx) return;

        const AudioContextClass =
            window.AudioContext || window.webkitAudioContext;

        if (!AudioContextClass) return;

        ctx = new AudioContextClass();

        // 参考项目使用的备用噪声素材
        noiseBuf = ctx.createBuffer(
            1,
            ctx.sampleRate * 2,
            ctx.sampleRate
        );

        const data = noiseBuf.getChannelData(0);

        for (let i = 0; i < data.length; i++) {
            data[i] = Math.random() * 2 - 1;
        }

        loadSamples();
    }

    function loadSamples() {
        if (loading) return loading;

        loading = Promise.all(
            Object.entries(FILES).map(async ([name, url]) => {
                const response = await fetch(url);

                if (!response.ok) {
                    throw new Error(`音效加载失败：${name}`);
                }

                const arrayBuffer = await response.arrayBuffer();
                const decoded = await ctx.decodeAudioData(arrayBuffer);

                buffers[name] = decoded;
            })
        ).catch(error => {
            console.error('音效素材加载失败：', error);
            loading = null;
        });

        return loading;
    }

    // 参考项目的 grain：从录音中抽取单次脆响
    function grain(
        name,
        volume,
        maxDuration = 0.4,
        delay = 0,
        pitch = 0,
        fixedDuration = 0,
        glide = 1,
        output = null
    ) {
        const buffer = buffers[name];
        const segments = META[name];

        if (!buffer || !segments || !on || !ctx) return false;

        const segment =
            segments[Math.floor(Math.random() * segments.length)];

        const rate = pitch || (0.85 + Math.random() * 0.4);
        const duration = fixedDuration ||
            Math.min(segment[1], maxDuration);

        const startTime = ctx.currentTime + delay;
        const normalizedVolume =
            volume / Math.max(0.06, segment[2]);

        const source = ctx.createBufferSource();
        const gain = ctx.createGain();

        source.buffer = buffer;

        source.playbackRate.setValueAtTime(rate, startTime);

        if (glide !== 1) {
            source.playbackRate.linearRampToValueAtTime(
                rate * glide,
                startTime + duration / rate
            );
        }

        gain.gain.setValueAtTime(normalizedVolume, startTime);
        gain.gain.setValueAtTime(
            normalizedVolume,
            startTime + duration / rate * 0.7
        );

        gain.gain.linearRampToValueAtTime(
            0.0001,
            startTime + duration / rate
        );

        source.connect(gain);
        gain.connect(output || ctx.destination);

        source.start(
            startTime,
            segment[0],
            duration + 0.02
        );

        return true;
    }

    // 蜡皮声音滤波：削掉尖锐高频，增加低频厚度
    function thick() {
        if (!waxOut) {
            waxOut = ctx.createBiquadFilter();
            waxOut.type = 'lowpass';
            waxOut.frequency.value = 5200;
            waxOut.Q.value = 0.5;

            const shelf = ctx.createBiquadFilter();
            shelf.type = 'lowshelf';
            shelf.frequency.value = 420;
            shelf.gain.value = 7;

            waxOut.connect(shelf);
            shelf.connect(ctx.destination);
        }

        return waxOut;
    }

    // 参考项目的蜡皮开裂音效
    function crack(count = 1, snapped = false) {
        if (!on || !ctx) return;

        const now = ctx.currentTime;

        if (
            buffers.crack1 &&
            buffers.crack2 &&
            (snapped || now - lastGrain > 0.035)
        ) {
            lastGrain = now;

            const number = Math.min(
                6,
                2 + count + (snapped ? 1 : 0)
            );

            const pitch = 0.98 + Math.random() * 0.16;
            const output = thick();

            let delay = 0;

            for (let i = 0; i < number; i++) {
                const name =
                    Math.random() < 0.5 ? 'crack1' : 'crack2';

                grain(
                    name,
                    (snapped ? 0.62 : 0.42) *
                        (1 - 0.1 * i) *
                        (0.7 + Math.random() * 0.5),
                    0.16,
                    delay,
                    pitch - 0.06 * i,
                    0,
                    0.8,
                    output
                );

                delay += 0.014 + Math.random() * 0.028;
            }

            grain(
                'shatter',
                snapped ? 0.62 : 0.24,
                0.3,
                0.012,
                snapped ? 0.9 : 0.78,
                0,
                0.85,
                output
            );
        }

        // 参考项目原本的高频细碎噪声层
        const number = Math.min(
            7,
            1 + count + (snapped ? 2 : 0)
        );

        for (let i = 0; i < number; i++) {
            const at =
                now + i * (0.008 + Math.random() * 0.028);

            const duration = 0.006 + Math.random() * 0.012;

            const source = ctx.createBufferSource();
            const filter = ctx.createBiquadFilter();
            const gain = ctx.createGain();

            source.buffer = noiseBuf;

            filter.type = 'highpass';
            filter.frequency.value =
                2200 + Math.random() * 3800;

            gain.gain.setValueAtTime(
                snapped ? 0.34 : 0.2,
                at
            );

            gain.gain.exponentialRampToValueAtTime(
                0.001,
                at + duration
            );

            source.connect(filter);
            filter.connect(gain);
            gain.connect(ctx.destination);

            source.start(
                at,
                Math.random() * 1.8,
                duration + 0.01
            );
        }
    }

    return {
        unlock() {
            init();

            if (ctx && ctx.state === 'suspended') {
                ctx.resume().catch(() => {});
            }

            return loading;
        },

        // 参考项目的蜡皮模式：按下时不播放持续挤压声
        startSqueeze() {},

        stopSqueeze() {},

        updateSqueeze() {},

        playCrack(amount = 1) {
            if (!ctx) return;

            crack(
                Math.max(1, Math.floor(amount)),
                amount >= 3
            );
        },

        // 参考项目的蜡皮模式松手不额外播放声音
        playRelease() {},

        setEnabled(value) {
            on = Boolean(value);
        }
    };
}
