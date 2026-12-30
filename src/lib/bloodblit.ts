// Zero-dependency browser host for bloodblit WebAssembly games.
// Ported to strict TypeScript for teufer.dev with mobile/fallback hardening.

export const CODE_TO_KEY_ID: Readonly<Record<string, number>> = Object.freeze({
	KeyA: 0, KeyB: 1, KeyC: 2, KeyD: 3, KeyE: 4, KeyF: 5, KeyG: 6, KeyH: 7,
	KeyI: 8, KeyJ: 9, KeyK: 10, KeyL: 11, KeyM: 12, KeyN: 13, KeyO: 14, KeyP: 15,
	KeyQ: 16, KeyR: 17, KeyS: 18, KeyT: 19, KeyU: 20, KeyV: 21, KeyW: 22, KeyX: 23,
	KeyY: 24, KeyZ: 25,
	Digit0: 26, Digit1: 27, Digit2: 28, Digit3: 29, Digit4: 30,
	Digit5: 31, Digit6: 32, Digit7: 33, Digit8: 34, Digit9: 35,
	ArrowLeft: 36, ArrowRight: 37, ArrowUp: 38, ArrowDown: 39,
	Space: 40, Enter: 41, Escape: 42, Tab: 43, Backspace: 44,
	ShiftLeft: 45, ShiftRight: 46, ControlLeft: 47, ControlRight: 48,
	AltLeft: 49, AltRight: 50,
	F1: 51, F2: 52, F3: 53, F4: 54, F5: 55, F6: 56,
	F7: 57, F8: 58, F9: 59, F10: 60, F11: 61, F12: 62,
	Minus: 63, Equal: 64, BracketLeft: 65, BracketRight: 66, Backslash: 67,
	Semicolon: 68, Quote: 69, Backquote: 70, Comma: 71, Period: 72, Slash: 73,
	Delete: 74, Home: 75, End: 76, PageUp: 77, PageDown: 78,
	CapsLock: 79, Insert: 80,
});

const WORKLET_CODE = `
class BloodblitAudioProcessor extends AudioWorkletProcessor {
  constructor() {
    super()
    this.queue = []
    this.offset = 0
    this.buffered = 0
    this.port.onmessage = (ev) => {
      const chunk = ev.data
      if (chunk && chunk.length > 0) {
        this.queue.push(chunk)
        this.buffered += chunk.length >> 1
      }
    }
  }
  process(inputs, outputs) {
    const out = outputs[0]
    if (!out || out.length < 2) return true
    const left = out[0]
    const right = out[1]
    const frames = left.length
    let i = 0
    while (i < frames && this.queue.length > 0) {
      const head = this.queue[0]
      left[i] = head[this.offset]
      right[i] = head[this.offset + 1]
      this.offset += 2
      this.buffered -= 1
      i += 1
      if (this.offset >= head.length) {
        this.queue.shift()
        this.offset = 0
      }
    }
    while (i < frames) {
      left[i] = 0
      right[i] = 0
      i += 1
    }
    if (this.buffered < 2048) {
      this.port.postMessage(this.buffered)
    }
    return true
  }
}
registerProcessor('bloodblit-audio', BloodblitAudioProcessor)
`;

interface BloodblitExports extends WebAssembly.Exports {
	memory: WebAssembly.Memory;
	__wasm_call_ctors?: () => void;
	blood_alloc: (size: number, align: number) => number;
	blood_free: (ptr: number, size: number) => void;
	bb_create: (width: number, height: number) => bigint | number;
	bb_destroy: (handle: bigint | number) => void;
	bb_step: (handle: bigint | number, dt: number, rgbaPtr: number, rgbaLen: number) => number;
	bb_key: (handle: bigint | number, keyId: number, down: number) => void;
	bb_char?: (handle: bigint | number, codepoint: number) => void;
	bb_blur?: (handle: bigint | number) => void;
	bb_mouse_move: (handle: bigint | number, x: number, y: number) => void;
	bb_mouse_button: (handle: bigint | number, button: number, down: number) => void;
	bb_mouse_wheel: (handle: bigint | number, deltaY: number) => void;
	bb_touch?: (handle: bigint | number, id: number, down: number, x: number, y: number) => void;
	bb_gamepad?: (
		handle: bigint | number,
		connected: number,
		buttonsMask: number,
		axis0: number,
		axis1: number,
		axis2: number,
		axis3: number,
	) => void;
	bb_audio?: (handle: bigint | number, ptr: number, len: number) => number;
	bb_set_sample_rate?: (handle: bigint | number, sampleRate: number) => void;
	bb_save?: (handle: bigint | number, ptr: number, cap: number) => number;
	bb_load?: (handle: bigint | number, ptr: number, len: number) => void;
}

export interface BloodblitOptions {
	width?: number;
	height?: number;
	integerScale?: boolean;
	saveKey?: string | null;
	saveCap?: number;
	onFps?: (fps: number) => void;
	onError?: (err: unknown) => void;
}

export interface BloodblitApp {
	toggleFullscreen: () => Promise<void> | undefined;
	setMuted: (nextMuted: boolean) => Promise<void>;
	triggerKey: (code: string) => void;
	destroy: () => void;
}

type WebkitAudioWindow = Window & {
	webkitAudioContext?: typeof AudioContext;
};

function bytesToBase64(bytes: Uint8Array): string {
	let bin = '';
	for (let i = 0; i < bytes.length; i++) {
		bin += String.fromCharCode(bytes[i]);
	}
	return btoa(bin);
}

function base64ToBytes(b64: string): Uint8Array {
	const bin = atob(b64);
	const out = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) {
		out[i] = bin.charCodeAt(i);
	}
	return out;
}

export async function startBloodblit(
	wasmUrl: string,
	canvas: HTMLCanvasElement,
	options: BloodblitOptions = {},
): Promise<BloodblitApp> {
	const width = options.width ?? canvas.width;
	const height = options.height ?? canvas.height;
	const integerScale = options.integerScale ?? true;
	const saveKey = options.saveKey ?? null;
	const saveCap = options.saveCap ?? 4096;
	const onFps = options.onFps ?? (() => {});
	const onError = options.onError ?? (() => {});

	canvas.width = width;
	canvas.height = height;
	canvas.style.touchAction = 'none';
	canvas.style.userSelect = 'none';
	canvas.style.setProperty('-webkit-user-select', 'none');
	canvas.style.setProperty('-webkit-touch-callout', 'none');

	if (typeof WebAssembly === 'undefined') {
		throw new Error('WebAssembly is not supported or disabled in this browser');
	}
	if (typeof BigInt === 'undefined') {
		throw new Error('BigInt is not supported in this browser');
	}

	const ctx = canvas.getContext('2d', { alpha: false }) || canvas.getContext('2d');
	if (!ctx) throw new Error('Could not acquire 2D canvas context');

	const response = await fetch(wasmUrl);
	if (!response.ok) {
		throw new Error(`Failed to fetch ${wasmUrl}: HTTP ${response.status}`);
	}

	let result: WebAssembly.WebAssemblyInstantiatedSource;
	if (typeof WebAssembly.instantiateStreaming === 'function') {
		try {
			result = await WebAssembly.instantiateStreaming(response.clone(), {});
		} catch (_streamErr) {
			result = await WebAssembly.instantiate(await response.arrayBuffer(), {});
		}
	} else {
		result = await WebAssembly.instantiate(await response.arrayBuffer(), {});
	}

	const e = result.instance.exports as BloodblitExports;
	if (typeof e.__wasm_call_ctors === 'function') {
		e.__wasm_call_ctors();
	}

	const handle = e.bb_create(width, height);
	if (!handle || handle === 0 || handle === BigInt(0)) {
		throw new Error('bb_create failed');
	}

	const rgbaLen = width * height * 4;
	const rgbaPtr = e.blood_alloc(rgbaLen, 16) >>> 0;
	if (!rgbaPtr) throw new Error('blood_alloc failed for framebuffer');

	const savePtr = saveKey && typeof e.bb_save === 'function'
		? (e.blood_alloc(saveCap, 16) >>> 0)
		: 0;

	if (saveKey && typeof e.bb_load === 'function') {
		try {
			const stored = localStorage.getItem(saveKey);
			if (stored) {
				const bytes = base64ToBytes(stored);
				if (bytes.length > 0) {
					const ptr = e.blood_alloc(bytes.length, 16) >>> 0;
					if (ptr) {
						new Uint8Array(e.memory.buffer, ptr, bytes.length).set(bytes);
						e.bb_load(handle, ptr, bytes.length);
						e.blood_free(ptr, bytes.length);
					}
				}
			}
		} catch (_err) {
			// Ignore unavailable/blocked localStorage
		}
	}

	// Audio setup: prefer AudioWorklet via Blob URL; fall back cleanly to ScriptProcessorNode
	const audioFrames = 1024;
	const audioLen = audioFrames * 2;
	const audioPtr = typeof e.bb_audio === 'function'
		? (e.blood_alloc(audioLen * 4, 16) >>> 0)
		: 0;
	let audioCtx: AudioContext | null = null;
	let audioNode: AudioNode | null = null;
	let audioStarting = false;
	let workletUrl: string | null = null;
	let workletNeedsPump = false;
	let muted = false;

	function pumpWorklet(): void {
		if (!audioNode || !audioPtr || typeof e.bb_audio !== 'function') return;
		if (!('port' in audioNode)) return;
		const workletNode = audioNode as AudioWorkletNode;
		e.bb_audio(handle, audioPtr, audioLen);
		const copy = new Float32Array(audioLen);
		if (!muted) {
			copy.set(new Float32Array(e.memory.buffer, audioPtr, audioLen));
		}
		workletNode.port.postMessage(copy, [copy.buffer]);
	}

	function attachScriptProcessor(nextCtx: AudioContext): ScriptProcessorNode {
		const node = nextCtx.createScriptProcessor(audioFrames, 0, 2);
		node.onaudioprocess = (ev: AudioProcessingEvent) => {
			if (typeof e.bb_audio !== 'function') return;
			e.bb_audio(handle, audioPtr, audioLen);
			const src = new Float32Array(e.memory.buffer, audioPtr, audioLen);
			const left = ev.outputBuffer.getChannelData(0);
			const right = ev.outputBuffer.getChannelData(1);
			if (muted) {
				left.fill(0);
				right.fill(0);
				return;
			}
			for (let i = 0; i < audioFrames; i++) {
				left[i] = src[i * 2];
				right[i] = src[i * 2 + 1];
			}
		};
		node.connect(nextCtx.destination);
		return node;
	}

	async function ensureAudio(): Promise<void> {
		if (muted || audioCtx || audioStarting || !audioPtr || typeof e.bb_audio !== 'function') return;
		const Ctx = window.AudioContext || (window as WebkitAudioWindow).webkitAudioContext;
		if (!Ctx) return;
		audioStarting = true;
		try {
			const nextCtx = new Ctx();
			if (nextCtx.state === 'suspended') {
				await nextCtx.resume().catch(() => {});
			}
			if (typeof e.bb_set_sample_rate === 'function') {
				e.bb_set_sample_rate(handle, nextCtx.sampleRate >>> 0);
			}
			let node: AudioNode | null = null;
			if (
				nextCtx.audioWorklet
				&& typeof Blob !== 'undefined'
				&& typeof URL !== 'undefined'
				&& typeof URL.createObjectURL === 'function'
			) {
				try {
					workletUrl = URL.createObjectURL(new Blob([WORKLET_CODE], { type: 'application/javascript' }));
					await nextCtx.audioWorklet.addModule(workletUrl);
					const workletNode = new AudioWorkletNode(nextCtx, 'bloodblit-audio', {
						numberOfInputs: 0,
						numberOfOutputs: 1,
						outputChannelCount: [2],
					});
					workletNode.port.onmessage = () => {
						workletNeedsPump = true;
					};
					workletNode.connect(nextCtx.destination);
					node = workletNode;
					workletNeedsPump = true;
				} catch (_workletErr) {
					if (workletUrl) {
						URL.revokeObjectURL(workletUrl);
						workletUrl = null;
					}
					node = null;
				}
			}
			if (!node) {
				node = attachScriptProcessor(nextCtx);
			}
			audioCtx = nextCtx;
			audioNode = node;
			if (workletNeedsPump) pumpWorklet();
		} catch (_err) {
			if (workletUrl) {
				URL.revokeObjectURL(workletUrl);
				workletUrl = null;
			}
		} finally {
			audioStarting = false;
		}
	}

	async function setMuted(nextMuted: boolean): Promise<void> {
		muted = nextMuted;
		if (muted) {
			if (audioCtx && audioCtx.state === 'running') {
				await audioCtx.suspend().catch(() => {});
			}
		} else if (audioCtx) {
			await audioCtx.resume().catch(() => {});
		} else {
			await ensureAudio();
		}
	}

	function applyScale(): void {
		const isFull =
			document.fullscreenElement === canvas
			|| document.fullscreenElement === canvas.parentElement;
		const narrow = window.innerWidth < 680;
		const parentWidth = canvas.parentElement ? canvas.parentElement.clientWidth : window.innerWidth;
		const maxW = isFull
			? window.innerWidth
			: Math.max(1, Math.min(parentWidth, window.innerWidth - 32));
		const maxH = isFull
			? window.innerHeight
			: Math.max(1, window.innerHeight - (narrow ? 140 : 160));
		const fitScale = Math.min(maxW / width, maxH / height);
		const scale = integerScale && fitScale >= 1
			? Math.floor(fitScale)
			: Math.max(0.1, fitScale);
		canvas.style.width = `${Math.floor(width * scale)}px`;
		canvas.style.height = `${Math.floor(height * scale)}px`;
	}

	function toCanvasPos(ev: PointerEvent): [number, number] {
		const rect = canvas.getBoundingClientRect();
		const sx = width / (rect.width || 1);
		const sy = height / (rect.height || 1);
		return [(ev.clientX - rect.left) * sx, (ev.clientY - rect.top) * sy];
	}

	const pendingReleases = new Map<number, number>();

	function triggerKey(code: string): void {
		void ensureAudio();
		const keyId = CODE_TO_KEY_ID[code];
		if (keyId !== undefined) {
			e.bb_key(handle, keyId, 1);
			pendingReleases.set(keyId, 2);
		}
		canvas.focus?.();
	}

	function onKeyDown(ev: KeyboardEvent): void {
		if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Space'].includes(ev.code)) {
			ev.preventDefault();
		}
		void ensureAudio();
		const keyId = CODE_TO_KEY_ID[ev.code];
		if (keyId !== undefined) {
			e.bb_key(handle, keyId, 1);
		}
		if (
			typeof e.bb_char === 'function'
			&& !ev.ctrlKey
			&& !ev.metaKey
			&& !ev.altKey
			&& ev.key
			&& ev.key.length === 1
		) {
			const cp = ev.key.codePointAt(0);
			if (cp !== undefined) {
				e.bb_char(handle, cp >>> 0);
			}
		}
	}

	function onKeyUp(ev: KeyboardEvent): void {
		const keyId = CODE_TO_KEY_ID[ev.code];
		if (keyId !== undefined) {
			e.bb_key(handle, keyId, 0);
		}
	}

	function onBlur(): void {
		if (typeof e.bb_blur === 'function') {
			e.bb_blur(handle);
		}
	}

	function onVisibilityChange(): void {
		if (document.hidden) onBlur();
	}

	function onPointerMove(ev: PointerEvent): void {
		const [x, y] = toCanvasPos(ev);
		if (ev.pointerType === 'touch') {
			ev.preventDefault();
			if (typeof e.bb_touch === 'function') {
				e.bb_touch(handle, ev.pointerId | 0, 1, x, y);
			}
		}
		e.bb_mouse_move(handle, x, y);
	}

	function onPointerDown(ev: PointerEvent): void {
		ev.preventDefault();
		canvas.focus?.();
		void ensureAudio();
		try {
			canvas.setPointerCapture?.(ev.pointerId);
		} catch (_err) {
			// Synthetic or unsupported pointer capture
		}
		const [x, y] = toCanvasPos(ev);
		if (ev.pointerType === 'touch') {
			if (typeof e.bb_touch === 'function') {
				e.bb_touch(handle, ev.pointerId | 0, 1, x, y);
			}
			e.bb_mouse_move(handle, x, y);
			e.bb_mouse_button(handle, 0, 1);
		} else {
			e.bb_mouse_move(handle, x, y);
			e.bb_mouse_button(handle, ev.button, 1);
		}
	}

	function onPointerUp(ev: PointerEvent): void {
		try {
			canvas.releasePointerCapture?.(ev.pointerId);
		} catch (_err) {
			// Ignore if not captured
		}
		if (ev.pointerType === 'touch') {
			const [x, y] = toCanvasPos(ev);
			if (typeof e.bb_touch === 'function') {
				e.bb_touch(handle, ev.pointerId | 0, 0, x, y);
			}
			e.bb_mouse_button(handle, 0, 0);
		} else {
			e.bb_mouse_button(handle, ev.button, 0);
		}
	}

	function onPointerCancel(ev: PointerEvent): void {
		try {
			canvas.releasePointerCapture?.(ev.pointerId);
		} catch (_err) {
			// Ignore if not captured
		}
		if (ev.pointerType === 'touch') {
			const [x, y] = toCanvasPos(ev);
			if (typeof e.bb_touch === 'function') {
				e.bb_touch(handle, ev.pointerId | 0, 0, x, y);
			}
			e.bb_mouse_button(handle, 0, 0);
		} else {
			e.bb_mouse_button(handle, ev.button ?? 0, 0);
		}
	}

	function onTouchStart(ev: TouchEvent): void {
		ev.preventDefault();
		void ensureAudio();
	}

	function onTouchMove(ev: TouchEvent): void {
		ev.preventDefault();
	}

	function onContextMenu(ev: MouseEvent): void {
		ev.preventDefault();
	}

	function onWheel(ev: WheelEvent): void {
		ev.preventDefault();
		e.bb_mouse_wheel(handle, ev.deltaY);
	}

	window.addEventListener('keydown', onKeyDown);
	window.addEventListener('keyup', onKeyUp);
	window.addEventListener('blur', onBlur);
	window.addEventListener('resize', applyScale);
	window.addEventListener('orientationchange', applyScale);
	document.addEventListener('visibilitychange', onVisibilityChange);
	document.addEventListener('fullscreenchange', applyScale);
	canvas.addEventListener('pointermove', onPointerMove);
	canvas.addEventListener('pointerdown', onPointerDown);
	canvas.addEventListener('pointerup', onPointerUp);
	canvas.addEventListener('pointercancel', onPointerCancel);
	canvas.addEventListener('touchstart', onTouchStart, { passive: false });
	canvas.addEventListener('touchmove', onTouchMove, { passive: false });
	canvas.addEventListener('contextmenu', onContextMenu);
	canvas.addEventListener('wheel', onWheel, { passive: false });

	applyScale();

	function pollGamepad(): void {
		if (typeof e.bb_gamepad !== 'function' || typeof navigator.getGamepads !== 'function') return;
		let pads: (Gamepad | null)[];
		try {
			pads = navigator.getGamepads();
		} catch (_err) {
			return;
		}
		if (!pads) return;
		let pad: Gamepad | null = null;
		for (let i = 0; i < pads.length; i++) {
			const candidate = pads[i];
			if (candidate && candidate.connected) {
				pad = candidate;
				break;
			}
		}
		if (!pad) {
			e.bb_gamepad(handle, 0, 0, 0, 0, 0, 0);
			return;
		}
		let mask = 0;
		const count = Math.min(16, pad.buttons.length);
		for (let i = 0; i < count; i++) {
			if (pad.buttons[i] && pad.buttons[i].pressed) mask |= 1 << i;
		}
		const dz = (v: number | undefined): number => {
			const val = v ?? 0;
			return Math.abs(val) < 0.08 ? 0 : val;
		};
		e.bb_gamepad(
			handle,
			1,
			mask >>> 0,
			dz(pad.axes[0]),
			dz(pad.axes[1]),
			dz(pad.axes[2]),
			dz(pad.axes[3]),
		);
	}

	let last = performance.now();
	let frames = 0;
	let fpsTimer = last;
	let rafId = 0;
	let stopped = false;

	function frame(now: number): void {
		if (stopped) return;
		try {
			const dt = Math.min(0.05, Math.max(0.001, (now - last) / 1000));
			last = now;

			pollGamepad();
			e.bb_step(handle, dt, rgbaPtr, rgbaLen);

			for (const [keyId, remaining] of pendingReleases.entries()) {
				const next = remaining - 1;
				if (next <= 0) {
					e.bb_key(handle, keyId, 0);
					pendingReleases.delete(keyId);
				} else {
					pendingReleases.set(keyId, next);
				}
			}

			const view = new Uint8ClampedArray(e.memory.buffer, rgbaPtr, rgbaLen);
			ctx!.putImageData(new ImageData(view, width, height), 0, 0);

			if (workletNeedsPump) {
				workletNeedsPump = false;
				pumpWorklet();
			}

			if (savePtr && saveKey && typeof e.bb_save === 'function') {
				const savedLen = e.bb_save(handle, savePtr, saveCap) >>> 0;
				if (savedLen > 0) {
					try {
						const bytes = new Uint8Array(e.memory.buffer, savePtr, savedLen);
						localStorage.setItem(saveKey, bytesToBase64(bytes));
					} catch (_err) {
						// Ignore quota/sandbox errors
					}
				}
			}

			frames++;
			if (now - fpsTimer >= 500) {
				onFps(Math.round((frames * 1000) / (now - fpsTimer)));
				frames = 0;
				fpsTimer = now;
			}
			rafId = requestAnimationFrame(frame);
		} catch (frameErr) {
			stopped = true;
			cancelAnimationFrame(rafId);
			onError(frameErr);
		}
	}

	rafId = requestAnimationFrame(frame);

	function toggleFullscreen(): Promise<void> | undefined {
		if (document.fullscreenElement) {
			return document.exitFullscreen?.();
		}
		return canvas.requestFullscreen?.();
	}

	function destroy(): void {
		if (stopped) return;
		stopped = true;
		cancelAnimationFrame(rafId);
		window.removeEventListener('keydown', onKeyDown);
		window.removeEventListener('keyup', onKeyUp);
		window.removeEventListener('blur', onBlur);
		window.removeEventListener('resize', applyScale);
		window.removeEventListener('orientationchange', applyScale);
		document.removeEventListener('visibilitychange', onVisibilityChange);
		document.removeEventListener('fullscreenchange', applyScale);
		canvas.removeEventListener('pointermove', onPointerMove);
		canvas.removeEventListener('pointerdown', onPointerDown);
		canvas.removeEventListener('pointerup', onPointerUp);
		canvas.removeEventListener('pointercancel', onPointerCancel);
		canvas.removeEventListener('touchstart', onTouchStart);
		canvas.removeEventListener('touchmove', onTouchMove);
		canvas.removeEventListener('contextmenu', onContextMenu);
		canvas.removeEventListener('wheel', onWheel);
		if (audioNode) audioNode.disconnect();
		if (audioCtx) audioCtx.close().catch(() => {});
		if (workletUrl) URL.revokeObjectURL(workletUrl);
		if (audioPtr) e.blood_free(audioPtr, audioLen * 4);
		if (savePtr) e.blood_free(savePtr, saveCap);
		e.blood_free(rgbaPtr, rgbaLen);
		e.bb_destroy(handle);
	}

	return { toggleFullscreen, setMuted, triggerKey, destroy };
}
