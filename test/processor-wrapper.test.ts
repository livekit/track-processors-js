import * as vision from '@mediapipe/tasks-vision';
import { type Track } from 'livekit-client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ProcessorWrapper from '../src/ProcessorWrapper';
import BackgroundTransformer from '../src/transformers/BackgroundTransformer';
import { type VideoTrackTransformer } from '../src/transformers/types';

function createCanvasTrack(): MediaStreamVideoTrack {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 48;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#00aa55';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  const stream = canvas.captureStream(0);
  const track = stream.getVideoTracks()[0] as MediaStreamVideoTrack & {
    requestFrame?: () => void;
  };
  track.requestFrame?.();
  return track;
}

describe('ProcessorWrapper and BackgroundTransformer init cleanup', () => {
  const tracksToStop: MediaStreamTrack[] = [];

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    for (const track of tracksToStop.splice(0)) {
      track.stop();
    }
    document.querySelectorAll('canvas[data-livekit-processor]').forEach((el) => el.remove());
  });

  it('releases the WebGL context when FilesetResolver.forVisionTasks fails', async () => {
    vi.spyOn(vision.FilesetResolver, 'forVisionTasks').mockRejectedValueOnce(
      new Error('fileset load failed'),
    );

    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 48;
    const video = document.createElement('video');
    const transformer = new BackgroundTransformer({ blurRadius: 10 });

    await expect(transformer.init({ outputCanvas: canvas, inputElement: video })).rejects.toThrow(
      'fileset load failed',
    );

    expect(canvas.getContext('webgl2')?.isContextLost()).toBe(true);
    expect(transformer.gl).toBeUndefined();
    expect(transformer.imageSegmenter).toBeUndefined();
  });

  it('releases the WebGL context and preserves the Event cause when ImageSegmenter.createFromOptions fails', async () => {
    vi.spyOn(vision.FilesetResolver, 'forVisionTasks').mockResolvedValueOnce({} as never);

    const script = document.createElement('script');
    script.src = 'https://example.invalid/vision_wasm_internal.js';
    const scriptEvent = new Event('error');
    Object.defineProperty(scriptEvent, 'target', { value: script });
    vi.spyOn(vision.ImageSegmenter, 'createFromOptions').mockRejectedValueOnce(scriptEvent);

    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 48;
    const video = document.createElement('video');
    const transformer = new BackgroundTransformer({ blurRadius: 10 });

    let caught: unknown;
    try {
      await transformer.init({ outputCanvas: canvas, inputElement: video });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toContain('https://example.invalid/vision_wasm_internal.js');
    expect((caught as Error & { cause?: unknown }).cause).toBe(scriptEvent);
    expect(canvas.getContext('webgl2')?.isContextLost()).toBe(true);
    expect(transformer.gl).toBeUndefined();
    expect(transformer.imageSegmenter).toBeUndefined();
  });

  it('stops trackGenerator, cancels processor.readable, and recovers after modern-path init failure', async () => {
    const track = createCanvasTrack();
    tracksToStop.push(track);
    const video = document.createElement('video');

    let capturedGenerator: MediaStreamTrackGenerator<VideoFrame> | undefined;
    let capturedProcessor: MediaStreamTrackProcessor<VideoFrame> | undefined;
    let failOnce = true;
    const destroy = vi.fn();

    const transformer: VideoTrackTransformer<Record<string, unknown>> = {
      async init() {
        capturedGenerator = wrapper.trackGenerator;
        capturedProcessor = wrapper.processor;
        if (failOnce) {
          failOnce = false;
          throw new Error('transformer init failed');
        }
        transformer.transformer = new TransformStream<VideoFrame, VideoFrame>({
          transform(frame, controller) {
            controller.enqueue(frame);
          },
        });
      },
      destroy,
      restart() {},
      transform(frame, controller) {
        controller.enqueue(frame);
      },
      update() {},
    };

    const wrapper = new ProcessorWrapper(transformer, 'test-init-fail-modern');
    await expect(
      wrapper.init({ kind: 'video' as Track.Kind, track, element: video }),
    ).rejects.toThrow('transformer init failed');

    expect(capturedGenerator?.readyState).toBe('ended');
    expect(capturedProcessor).toBeDefined();
    // Cancelling the unpiped readable stream closes any reader immediately.
    const reader = capturedProcessor!.readable.getReader();
    await expect(reader.read()).resolves.toEqual({ value: undefined, done: true });
    reader.releaseLock();

    expect(destroy).toHaveBeenCalledTimes(1);
    expect(wrapper.processedTrack).toBeUndefined();
    expect(track.readyState).toBe('live');

    // A subsequent init() succeeds cleanly on the same wrapper instance.
    await wrapper.init({ kind: 'video' as Track.Kind, track, element: video });
    expect(wrapper.processedTrack?.readyState).toBe('live');
    await wrapper.destroy();
    expect(wrapper.processedTrack).toBeUndefined();
  });

  it('removes fallback canvas and stops captured stream tracks when transformer.init fails', async () => {
    vi.stubGlobal('MediaStreamTrackGenerator', undefined);
    const track = createCanvasTrack();
    tracksToStop.push(track);
    const video = document.createElement('video');

    const capturedStreams: MediaStream[] = [];
    const origCaptureStream = HTMLCanvasElement.prototype.captureStream;
    vi.spyOn(HTMLCanvasElement.prototype, 'captureStream').mockImplementation(function (
      this: HTMLCanvasElement,
      frameRequestRate?: number,
    ) {
      const stream = origCaptureStream.call(this, frameRequestRate);
      capturedStreams.push(stream);
      return stream;
    });

    const destroy = vi.fn();
    const failingTransformer: VideoTrackTransformer<Record<string, unknown>> = {
      async init() {
        throw new Error('fallback transformer init failed');
      },
      destroy,
      restart() {},
      transform(frame, controller) {
        controller.enqueue(frame);
      },
      update() {},
    };

    const wrapper = new ProcessorWrapper(failingTransformer, 'test-init-fail-fallback');
    await expect(
      wrapper.init({ kind: 'video' as Track.Kind, track, element: video }),
    ).rejects.toThrow('fallback transformer init failed');

    expect(
      document.querySelector('canvas[data-livekit-processor="test-init-fail-fallback"]'),
    ).toBeNull();
    expect(capturedStreams).toHaveLength(1);
    for (const capturedTrack of capturedStreams[0].getTracks()) {
      expect(capturedTrack.readyState).toBe('ended');
    }
    expect(destroy).toHaveBeenCalledTimes(1);
    expect(wrapper.processedTrack).toBeUndefined();
    expect(track.readyState).toBe('live');
  });

  it('cancels before transformer.init starts when destroy() is called during setup', async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 48;
    // Track with zero initial settings so waitForTrackResolution awaits.
    const track = canvas.captureStream(0).getVideoTracks()[0] as MediaStreamVideoTrack;
    tracksToStop.push(track);
    const video = document.createElement('video');

    const initSpy = vi.fn();
    const destroySpy = vi.fn();
    const transformer: VideoTrackTransformer<Record<string, unknown>> = {
      init: initSpy,
      destroy: destroySpy,
      restart() {},
      transform(frame, controller) {
        controller.enqueue(frame);
      },
      update() {},
    };

    const wrapper = new ProcessorWrapper(transformer, 'test-destroy-during-setup');
    const initPromise = wrapper.init({ kind: 'video' as Track.Kind, track, element: video });
    const destroyPromise = wrapper.destroy();

    await Promise.all([initPromise, destroyPromise]);

    expect(initSpy).not.toHaveBeenCalled();
    expect(destroySpy).not.toHaveBeenCalled();
    expect(wrapper.trackGenerator).toBeUndefined();
    expect(wrapper.processedTrack).toBeUndefined();
    expect(
      document.querySelector('canvas[data-livekit-processor="test-destroy-during-setup"]'),
    ).toBeNull();
    expect(track.readyState).toBe('live');
  });

  it('waits and cleans up modern-path resources when destroy() is called during transformer.init', async () => {
    const track = createCanvasTrack();
    tracksToStop.push(track);
    const video = document.createElement('video');

    let markInitEntered!: () => void;
    const initEntered = new Promise<void>((resolve) => {
      markInitEntered = resolve;
    });
    let resolveTransformerInit!: () => void;
    const transformerInitDone = new Promise<void>((resolve) => {
      resolveTransformerInit = resolve;
    });

    let capturedGenerator: MediaStreamTrackGenerator<VideoFrame> | undefined;
    let capturedProcessor: MediaStreamTrackProcessor<VideoFrame> | undefined;
    const destroy = vi.fn();
    const slowTransformer: VideoTrackTransformer<Record<string, unknown>> = {
      async init() {
        capturedGenerator = wrapper.trackGenerator;
        capturedProcessor = wrapper.processor;
        slowTransformer.transformer = new TransformStream<VideoFrame, VideoFrame>({
          transform(frame, controller) {
            controller.enqueue(frame);
          },
        });
        markInitEntered();
        await transformerInitDone;
      },
      destroy,
      restart() {},
      transform(frame, controller) {
        controller.enqueue(frame);
      },
      update() {},
    };

    const wrapper = new ProcessorWrapper(slowTransformer, 'test-destroy-during-init');
    const initPromise = wrapper.init({ kind: 'video' as Track.Kind, track, element: video });
    await initEntered;

    let destroyResolved = false;
    const destroyPromise = wrapper.destroy().then(() => {
      destroyResolved = true;
    });
    await Promise.resolve();
    expect(destroyResolved).toBe(false);

    resolveTransformerInit();
    await Promise.all([initPromise, destroyPromise]);

    expect(destroy).toHaveBeenCalledTimes(1);
    expect(wrapper.processedTrack).toBeUndefined();
    expect(capturedGenerator?.readyState).toBe('ended');
    const reader = capturedProcessor!.readable.getReader();
    await expect(reader.read()).resolves.toEqual({ value: undefined, done: true });
    reader.releaseLock();
    expect(track.readyState).toBe('live');
  });

  it('waits and cleans up fallback resources when destroy() is called during transformer.init', async () => {
    vi.stubGlobal('MediaStreamTrackGenerator', undefined);
    const track = createCanvasTrack();
    tracksToStop.push(track);
    const video = document.createElement('video');

    const capturedStreams: MediaStream[] = [];
    const origCaptureStream = HTMLCanvasElement.prototype.captureStream;
    vi.spyOn(HTMLCanvasElement.prototype, 'captureStream').mockImplementation(function (
      this: HTMLCanvasElement,
      frameRequestRate?: number,
    ) {
      const stream = origCaptureStream.call(this, frameRequestRate);
      capturedStreams.push(stream);
      return stream;
    });

    let markInitEntered!: () => void;
    const initEntered = new Promise<void>((resolve) => {
      markInitEntered = resolve;
    });
    let resolveTransformerInit!: () => void;
    const transformerInitDone = new Promise<void>((resolve) => {
      resolveTransformerInit = resolve;
    });

    const destroy = vi.fn();
    const slowTransformer: VideoTrackTransformer<Record<string, unknown>> = {
      async init() {
        markInitEntered();
        await transformerInitDone;
      },
      destroy,
      restart() {},
      transform(frame, controller) {
        controller.enqueue(frame);
      },
      update() {},
    };

    const wrapper = new ProcessorWrapper(slowTransformer, 'test-destroy-during-init-fallback');
    const initPromise = wrapper.init({ kind: 'video' as Track.Kind, track, element: video });
    await initEntered;

    const destroyPromise = wrapper.destroy();
    resolveTransformerInit();
    await Promise.all([initPromise, destroyPromise]);

    expect(destroy).toHaveBeenCalledTimes(1);
    expect(
      document.querySelector('canvas[data-livekit-processor="test-destroy-during-init-fallback"]'),
    ).toBeNull();
    expect(capturedStreams).toHaveLength(1);
    for (const capturedTrack of capturedStreams[0].getTracks()) {
      expect(capturedTrack.readyState).toBe('ended');
    }
    expect(wrapper.processedTrack).toBeUndefined();
    expect(track.readyState).toBe('live');
  });

  it('resolves destroy() cleanly when an in-flight transformer.init rejects', async () => {
    const track = createCanvasTrack();
    tracksToStop.push(track);
    const video = document.createElement('video');

    let markInitEntered!: () => void;
    const initEntered = new Promise<void>((resolve) => {
      markInitEntered = resolve;
    });
    let rejectTransformerInit!: (err: Error) => void;
    const transformerInitDone = new Promise<void>((_resolve, reject) => {
      rejectTransformerInit = reject;
    });

    const destroy = vi.fn();
    const failingTransformer: VideoTrackTransformer<Record<string, unknown>> = {
      async init() {
        markInitEntered();
        await transformerInitDone;
      },
      destroy,
      restart() {},
      transform(frame, controller) {
        controller.enqueue(frame);
      },
      update() {},
    };

    const wrapper = new ProcessorWrapper(failingTransformer, 'test-destroy-during-failing-init');
    const initPromise = wrapper.init({ kind: 'video' as Track.Kind, track, element: video });
    await initEntered;

    const destroyPromise = wrapper.destroy();
    rejectTransformerInit(new Error('model download failed'));

    await expect(initPromise).rejects.toThrow('model download failed');
    await expect(destroyPromise).resolves.toBeUndefined();
    expect(destroy).toHaveBeenCalledTimes(1);
    expect(wrapper.processedTrack).toBeUndefined();
  });

  it('does not resurrect a processor when permanent destroy() interrupts restart()', async () => {
    const track1 = createCanvasTrack();
    const track2 = createCanvasTrack();
    tracksToStop.push(track1, track2);
    const video = document.createElement('video');

    let markDestroyEntered!: () => void;
    const destroyEntered = new Promise<void>((resolve) => {
      markDestroyEntered = resolve;
    });
    let finishDestroy!: () => void;
    const destroyRelease = new Promise<void>((resolve) => {
      finishDestroy = resolve;
    });

    const initSpy = vi.fn(() => {
      transformer.transformer = new TransformStream<VideoFrame, VideoFrame>({
        transform(frame, controller) {
          controller.enqueue(frame);
        },
      });
    });
    const destroySpy = vi.fn(async () => {
      markDestroyEntered();
      await destroyRelease;
      transformer.transformer = undefined;
    });

    const transformer: VideoTrackTransformer<Record<string, unknown>> = {
      init: initSpy,
      destroy: destroySpy,
      restart() {},
      transform(frame, controller) {
        controller.enqueue(frame);
      },
      update() {},
    };

    const wrapper = new ProcessorWrapper(transformer, 'test-restart-cancelled-by-destroy');
    await wrapper.init({ kind: 'video' as Track.Kind, track: track1, element: video });
    expect(initSpy).toHaveBeenCalledTimes(1);

    const restartPromise = wrapper.restart({
      kind: 'video' as Track.Kind,
      track: track2,
      element: video,
    });
    await destroyEntered;

    // Permanent destroy arrives while restart() is tearing down the previous run.
    const permanentDestroyPromise = wrapper.destroy();
    finishDestroy();
    await Promise.all([restartPromise, permanentDestroyPromise]);

    expect(initSpy).toHaveBeenCalledTimes(1);
    expect(destroySpy).toHaveBeenCalledTimes(1);
    expect(wrapper.processedTrack).toBeUndefined();
  });

  it('does not resurrect a processor when destroy() arrives while init() waits on teardown', async () => {
    const track1 = createCanvasTrack();
    const track2 = createCanvasTrack();
    tracksToStop.push(track1, track2);
    const video = document.createElement('video');

    let markDestroyEntered!: () => void;
    const destroyEntered = new Promise<void>((resolve) => {
      markDestroyEntered = resolve;
    });
    let finishDestroy!: () => void;
    const destroyRelease = new Promise<void>((resolve) => {
      finishDestroy = resolve;
    });

    const initSpy = vi.fn(() => {
      transformer.transformer = new TransformStream<VideoFrame, VideoFrame>({
        transform(frame, controller) {
          controller.enqueue(frame);
        },
      });
    });
    const destroySpy = vi.fn(async () => {
      markDestroyEntered();
      await destroyRelease;
      transformer.transformer = undefined;
    });

    const transformer: VideoTrackTransformer<Record<string, unknown>> = {
      init: initSpy,
      destroy: destroySpy,
      restart() {},
      transform(frame, controller) {
        controller.enqueue(frame);
      },
      update() {},
    };

    const wrapper = new ProcessorWrapper(transformer, 'test-init-cancelled-while-waiting');
    await wrapper.init({ kind: 'video' as Track.Kind, track: track1, element: video });

    // Re-init starts tearing down run 1; permanent destroy arrives while teardown is pending.
    const reinitPromise = wrapper.init({
      kind: 'video' as Track.Kind,
      track: track2,
      element: video,
    });
    await destroyEntered;

    const destroyPromise = wrapper.destroy();
    finishDestroy();
    await Promise.all([reinitPromise, destroyPromise]);

    expect(initSpy).toHaveBeenCalledTimes(1);
    expect(destroySpy).toHaveBeenCalledTimes(1);
    expect(wrapper.processedTrack).toBeUndefined();
  });

  it('lets the newest overlapping restart() win without dropping it', async () => {
    const track1 = createCanvasTrack();
    const track2 = createCanvasTrack();
    const track3 = createCanvasTrack();
    const track4 = createCanvasTrack();
    tracksToStop.push(track1, track2, track3, track4);
    const video = document.createElement('video');

    let markDestroyEntered!: () => void;
    const destroyEntered = new Promise<void>((resolve) => {
      markDestroyEntered = resolve;
    });
    let finishDestroy!: () => void;
    const destroyRelease = new Promise<void>((resolve) => {
      finishDestroy = resolve;
    });

    const initTracks: MediaStreamTrack[] = [];
    const destroyOptionsSeen: Array<{ willProcessorRestart: boolean } | undefined> = [];
    const transformer: VideoTrackTransformer<Record<string, unknown>> = {
      init() {
        initTracks.push(wrapper.source!);
        transformer.transformer = new TransformStream<VideoFrame, VideoFrame>({
          transform(frame, controller) {
            controller.enqueue(frame);
          },
        });
      },
      async destroy(opts) {
        destroyOptionsSeen.push(opts);
        if (destroyOptionsSeen.length === 1) {
          markDestroyEntered();
          await destroyRelease;
        }
        transformer.transformer = undefined;
      },
      restart() {},
      transform(frame, controller) {
        controller.enqueue(frame);
      },
      update() {},
    };

    const wrapper = new ProcessorWrapper(transformer, 'test-overlapping-restarts');
    await wrapper.init({ kind: 'video' as Track.Kind, track: track1, element: video });

    const r1 = wrapper.restart({ kind: 'video' as Track.Kind, track: track2, element: video });
    await destroyEntered;
    const r2 = wrapper.restart({ kind: 'video' as Track.Kind, track: track3, element: video });
    const r3 = wrapper.restart({ kind: 'video' as Track.Kind, track: track4, element: video });

    finishDestroy();
    await Promise.all([r1, r2, r3]);

    expect(initTracks).toEqual([track1, track4]);
    expect(destroyOptionsSeen).toEqual([{ willProcessorRestart: true }]);
    expect(wrapper.processedTrack?.readyState).toBe('live');

    await wrapper.destroy();
    expect(wrapper.processedTrack).toBeUndefined();
  });

  it('releases WebGL in BackgroundTransformer.destroy() even if segmenter.close() throws and cleans up end-to-end through ProcessorWrapper', async () => {
    vi.spyOn(vision.FilesetResolver, 'forVisionTasks').mockRejectedValueOnce(
      new Error('network down'),
    );

    const track = createCanvasTrack();
    tracksToStop.push(track);
    const video = document.createElement('video');
    const bgTransformer = new BackgroundTransformer({ blurRadius: 8 });
    const wrapper = new ProcessorWrapper(bgTransformer, 'test-bg-e2e-fail');

    await expect(
      wrapper.init({ kind: 'video' as Track.Kind, track, element: video }),
    ).rejects.toThrow('network down');

    expect(bgTransformer.gl).toBeUndefined();
    expect(wrapper.processedTrack).toBeUndefined();
    expect(track.readyState).toBe('live');

    // Direct BackgroundTransformer.destroy() error isolation when segmenter.close() throws.
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 48;
    const bg2 = new BackgroundTransformer({ blurRadius: 8 });
    vi.spyOn(vision.FilesetResolver, 'forVisionTasks').mockResolvedValueOnce({} as never);
    const closeSpy = vi.fn().mockRejectedValueOnce(new Error('segmenter close failed'));
    vi.spyOn(vision.ImageSegmenter, 'createFromOptions').mockResolvedValueOnce({
      close: closeSpy,
    } as never);

    await bg2.init({ outputCanvas: canvas, inputElement: video });
    await expect(bg2.destroy()).rejects.toThrow('segmenter close failed');
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(canvas.getContext('webgl2')?.isContextLost()).toBe(true);
    expect(bg2.gl).toBeUndefined();
  });

  it('transitions to destroyed and recovers even if transformer.destroy() throws during teardown', async () => {
    const track = createCanvasTrack();
    tracksToStop.push(track);
    const video = document.createElement('video');

    let throwOnDestroy = true;
    const transformer: VideoTrackTransformer<Record<string, unknown>> = {
      init() {
        transformer.transformer = new TransformStream<VideoFrame, VideoFrame>({
          transform(frame, controller) {
            controller.enqueue(frame);
          },
        });
      },
      async destroy() {
        transformer.transformer = undefined;
        if (throwOnDestroy) {
          throwOnDestroy = false;
          throw new Error('destroy boom');
        }
      },
      restart() {},
      transform(frame, controller) {
        controller.enqueue(frame);
      },
      update() {},
    };

    const wrapper = new ProcessorWrapper(transformer, 'test-teardown-error-recovery');
    await wrapper.init({ kind: 'video' as Track.Kind, track, element: video });
    await expect(wrapper.destroy()).resolves.toBeUndefined();
    expect(wrapper.processedTrack).toBeUndefined();

    // Recovery: a subsequent init() still works cleanly.
    await wrapper.init({ kind: 'video' as Track.Kind, track, element: video });
    expect(wrapper.processedTrack?.readyState).toBe('live');
    await wrapper.destroy();
    expect(wrapper.processedTrack).toBeUndefined();
  });

  it('ignores a queued pipeTo rejection when restart() runs in the same tick', async () => {
    const track1 = createCanvasTrack();
    const track2 = createCanvasTrack();
    tracksToStop.push(track1, track2);
    const video = document.createElement('video');

    let firstController: TransformStreamDefaultController<VideoFrame> | undefined;
    let initCount = 0;
    const transformer: VideoTrackTransformer<Record<string, unknown>> = {
      init() {
        initCount += 1;
        const isFirst = initCount === 1;
        transformer.transformer = new TransformStream<VideoFrame, VideoFrame>({
          start(controller) {
            if (isFirst) {
              firstController = controller;
            }
          },
          transform(frame, controller) {
            controller.enqueue(frame);
          },
        });
      },
      destroy() {
        transformer.transformer = undefined;
      },
      restart() {},
      transform(frame, controller) {
        controller.enqueue(frame);
      },
      update() {},
    };

    const wrapper = new ProcessorWrapper(transformer, 'test-stale-pipeto-error-vs-restart');
    try {
      await wrapper.init({ kind: 'video' as Track.Kind, track: track1, element: video });
      expect(firstController).toBeDefined();

      // Error the first transform stream (queuing pipeTo's .catch microtask) and immediately restart.
      firstController!.error(new Error('transient stream failure'));
      await wrapper.restart({ kind: 'video' as Track.Kind, track: track2, element: video });

      expect(initCount).toBe(2);
      expect(wrapper.processedTrack?.readyState).toBe('live');
    } finally {
      await wrapper.destroy();
    }
  });
});
