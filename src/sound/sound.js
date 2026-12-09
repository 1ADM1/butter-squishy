// Web Audio 合成音效：不依赖外部音频文件。
// 浏览器会在用户第一次按压黄油时解锁 AudioContext。

export function createSquishySound() {
    let context = null;
    let master = null;
    let squeezeSource = null;
    let squeezeGain = null;
    let squeezeLow = null;
    let lastCrackAt = 0;
    let enabled = true;

    function ensureContext() {
        if (!enabled) return null;

        if (!context) {
            const AudioContextClass = window.AudioContext || window.webkitAudioContext;
            if (!AudioContextClass) return null;

            context = new AudioContextClass();
            master = context.createGain();
            master.gain.value = 0.42;
            master.connect(context.destination);
        }

        if (context.state === 'suspended') {
            context.resume().catch(() => {});
        }
        return context;
    }

    function makeNoiseBuffer(duration = 1) {
        const sampleRate = context.sampleRate;
        const buffer = context.createBuffer(1, Math.floor(sampleRate * duration), sampleRate);
        const data = buffer.getChannelData(0);
        for (let i = 0; i < data.length; i++) {
            data[i] = (Math.random() * 2 - 1) * 0.7;
        }
        return buffer;
    }

    function startSqueeze() {
        const ctx = ensureContext();
        if (!ctx || squeezeSource) return;

        const source = ctx.createBufferSource();
        source.buffer = makeNoiseBuffer(1.2);
        source.loop = true;

        const low = ctx.createBiquadFilter();
        low.type = 'lowpass';
        low.frequency.value = 620;
        low.Q.value = 0.7;

        const high = ctx.createBiquadFilter();
        high.type = 'highpass';
        high.frequency.value = 95;

        const gain = ctx.createGain();
        gain.gain.setValueAtTime(0.0001, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.045, ctx.currentTime + 0.12);

        source.connect(high);
        high.connect(low);
        low.connect(gain);
        gain.connect(master);
        source.start();

        squeezeSource = source;
        squeezeGain = gain;
        squeezeLow = low;
    }

    function stopSqueeze() {
        if (!context || !squeezeSource || !squeezeGain) return;
        const now = context.currentTime;
        squeezeGain.gain.cancelScheduledValues(now);
        squeezeGain.gain.setTargetAtTime(0.0001, now, 0.045);
        const source = squeezeSource;
        squeezeSource = null;
        squeezeGain = null;
        squeezeLow = null;
        try { source.stop(now + 0.22); } catch (_) {}
    }

    // 按得越深，挤压声越低沉。
    function updateSqueeze(depth) {
        if (!context || !squeezeLow) return;
        const p = Math.max(0, Math.min(1, depth));
        squeezeLow.frequency.setTargetAtTime(620 - 340 * p, context.currentTime, 0.08);
    }

    function playCrack(amount = 1) {
        const ctx = ensureContext();
        if (!ctx) return;

        // 一次连续脱落可能在同一帧产生多块碎片，做短暂节流避免声音炸成机关枪。
        const nowMs = performance.now();
        if (nowMs - lastCrackAt < 75) return;
        lastCrackAt = nowMs;

        const strength = Math.max(0.65, Math.min(1.5, 0.65 + amount * 0.12));
        const now = ctx.currentTime;
        const source = ctx.createBufferSource();
        source.buffer = makeNoiseBuffer(0.18);

        const band = ctx.createBiquadFilter();
        band.type = 'bandpass';
        band.frequency.setValueAtTime(2100 + Math.random() * 900, now);
        band.Q.value = 0.85;

        const gain = ctx.createGain();
        gain.gain.setValueAtTime(0.0001, now);
        gain.gain.exponentialRampToValueAtTime(0.22 * strength, now + 0.006);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.105);

        source.connect(band);
        band.connect(gain);
        gain.connect(master);
        source.start(now);
        source.stop(now + 0.13);

        // 很短的高频脆响，让碎片断开的瞬间更清楚。
        const click = ctx.createOscillator();
        const clickGain = ctx.createGain();
        click.type = 'triangle';
        click.frequency.setValueAtTime(1650 + Math.random() * 500, now);
        click.frequency.exponentialRampToValueAtTime(620, now + 0.035);
        clickGain.gain.setValueAtTime(0.0001, now);
        clickGain.gain.exponentialRampToValueAtTime(0.045 * strength, now + 0.003);
        clickGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.045);
        click.connect(clickGain);
        clickGain.connect(master);
        click.start(now);
        click.stop(now + 0.05);
    }

    function playRelease(slow = false) {
        const ctx = ensureContext();
        if (!ctx) return;
        const now = ctx.currentTime;

        const oscillator = ctx.createOscillator();
        const gain = ctx.createGain();
        oscillator.type = 'triangle';
        // 慢回弹：更低、更长，和约 2 秒的鼓起对得上。
        const f0 = slow ? 140 : 185;
        const f1 = slow ? 52 : 92;
        const len = slow ? 0.9 : 0.24;
        oscillator.frequency.setValueAtTime(f0, now);
        oscillator.frequency.exponentialRampToValueAtTime(f1, now + len * 0.8);
        gain.gain.setValueAtTime(0.0001, now);
        gain.gain.exponentialRampToValueAtTime(slow ? 0.07 : 0.055, now + (slow ? 0.12 : 0.018));
        gain.gain.exponentialRampToValueAtTime(0.0001, now + len);
        oscillator.connect(gain);
        gain.connect(master);
        oscillator.start(now);
        oscillator.stop(now + len + 0.02);
    }

    function setEnabled(value) {
        enabled = Boolean(value);
        if (!enabled) stopSqueeze();
        if (master && context) {
            master.gain.setTargetAtTime(enabled ? 0.42 : 0, context.currentTime, 0.025);
        }
    }

    return {
        unlock: ensureContext,
        startSqueeze,
        stopSqueeze,
        updateSqueeze,
        playCrack,
        playRelease,
        setEnabled
    };
}