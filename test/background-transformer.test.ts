import * as vision from '@mediapipe/tasks-vision';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { BackgroundProcessor } from '../src';
import { MediaPipeSegmenter } from '../src/segmentation';
import type { SegmentationBackend } from '../src/segmentation';
import BackgroundTransformer from '../src/transformers/BackgroundTransformer';
import { setupWebGL } from '../src/webgl';

describe('BackgroundTransformer lifecycle', () => {
  it('preserves zero on the first processed frame', async () => {
    const processor = new BackgroundTransformer({ blurRadius: 10 });
    const canvas = new OffscreenCanvas(2, 2);
    canvas.getContext('2d')!.fillRect(0, 0, 2, 2);
    processor.canvas = canvas;
    processor.imageSegmenter = {
      segmentForVideo: vi.fn((_frame, _time, callback) => {
        callback({ confidenceMasks: [], close: vi.fn() });
      }),
    } as unknown as NonNullable<typeof processor.imageSegmenter>;
    const enqueued: VideoFrame[] = [];
    const controller = {
      enqueue: (output: VideoFrame) => enqueued.push(output),
    } as TransformStreamDefaultController<VideoFrame>;
    const input = [
      new VideoFrame(canvas, { timestamp: 0 }),
      new VideoFrame(canvas, { timestamp: 33333 }),
    ];

    try {
      for (const frame of input) {
        await processor.transform(frame, controller);
      }

      expect(enqueued.map((frame) => frame.timestamp)).toEqual([0, 0, 33333]);
    } finally {
      input.forEach((frame) => frame.close());
      enqueued.forEach((frame) => frame.close());
    }
  });

  it('drops the first frame when destroyed while waiting for it to render', async () => {
    const processor = new BackgroundTransformer({ blurRadius: 10 });
    const canvas = new OffscreenCanvas(2, 2);
    canvas.getContext('2d')!.fillRect(0, 0, 2, 2);
    const frame = new VideoFrame(canvas, { timestamp: 0 });
    const video = document.createElement('video');
    let renderFrame!: VideoFrameRequestCallback;
    vi.spyOn(video, 'requestVideoFrameCallback').mockImplementation((callback) => {
      renderFrame = callback;
      return 1;
    });
    const segmentForVideo = vi.fn(() => {
      throw new Error('segmenter is closed');
    });
    const close = vi.fn();
    processor.imageSegmenter = { close, segmentForVideo } as unknown as NonNullable<
      typeof processor.imageSegmenter
    >;
    processor.canvas = canvas;
    processor.inputVideo = video;
    const enqueued: VideoFrame[] = [];
    const controller = {
      enqueue: (output: VideoFrame) => enqueued.push(output),
    } as TransformStreamDefaultController<VideoFrame>;

    try {
      const transforming = processor.transform(frame, controller);
      expect(enqueued).toHaveLength(1);
      await processor.destroy();
      renderFrame(0, { expectedDisplayTime: 0, presentationTime: 0 } as VideoFrameCallbackMetadata);
      await transforming;

      expect(close).toHaveBeenCalledTimes(1);
      expect(segmentForVideo).not.toHaveBeenCalled();
      expect(processor.imageSegmenter).toBeUndefined();
      expect(frame.codedWidth).toBe(0);
      expect(enqueued).toHaveLength(1);
    } finally {
      frame.close();
      enqueued.forEach((output) => output.close());
    }
  });
});

describe('BackgroundTransformer with a custom segmentation backend', () => {
  let image: ImageBitmap;
  // The person's silhouette, 1 for the background
  let mask: ImageBitmap;

  beforeAll(async () => {
    const load = async (name: string) =>
      createImageBitmap(await (await fetch(new URL(`./fixtures/${name}`, import.meta.url))).blob());
    [image, mask] = await Promise.all([load('robot-office.jpg'), load('robot-office-mask.png')]);
  });

  function uploadMask(canvas: OffscreenCanvas | HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2') as WebGL2RenderingContext;
    const texture = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, mask);
    return texture;
  }

  /** An asynchronous backend. Each segment() call stays pending until the test finishes it. */
  function createBackend() {
    const calls: string[] = [];
    const pending: {
      finish: () => void;
      finishWithoutMask: () => void;
      fail: (error: Error) => void;
    }[] = [];
    let texture: WebGLTexture;
    const backend: SegmentationBackend = {
      init: vi.fn(async ({ canvas }) => {
        calls.push('init');
        texture = uploadMask(canvas);
      }),
      segment: (_frame, _timestampMs, done) => {
        calls.push('segment');
        pending.push({
          finish: () => done({ texture, isBackground: true }),
          finishWithoutMask: () => done(),
          fail: (error) => done(undefined, error),
        });
      },
      destroy: () => {
        calls.push('destroy');
      },
    };
    return { backend, calls, pending };
  }

  async function createTransformer(segmenter: SegmentationBackend) {
    const transformer = new BackgroundTransformer({ blurRadius: 10, segmenter });
    await transformer.init({
      outputCanvas: new OffscreenCanvas(image.width, image.height),
      inputElement: document.createElement('video'),
    });
    // The first frame waits for the input video to render, and there is none here
    transformer.isFirstFrame = false;
    const output: VideoFrame[] = [];
    const controller = {
      enqueue: (frame: VideoFrame) => output.push(frame),
    } as TransformStreamDefaultController<VideoFrame>;
    const transform = (timestamp: number) =>
      transformer.transform(new VideoFrame(image, { timestamp }), controller);
    return { transformer, output, transform };
  }

  function pixels(source: VideoFrame | OffscreenCanvas) {
    const canvas = new OffscreenCanvas(image.width, image.height);
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(source, 0, 0);
    return ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  }

  it('composites a frame with the mask its backend hands over for it', async () => {
    const { backend, calls, pending } = createBackend();
    const { transformer, output, transform } = await createTransformer(backend);
    expect(backend.init).toHaveBeenCalledWith({
      canvas: transformer.canvas,
      maskBlending: 'alpha',
    });

    const transforming = transform(0);
    expect(output).toHaveLength(0);
    pending[0].finish();
    await transforming;

    // What the pipeline renders for this frame and mask on its own
    const canvas = new OffscreenCanvas(image.width, image.height);
    const pipeline = setupWebGL(canvas)!;
    pipeline.setBlurRadius(10);
    const frame = new VideoFrame(image, { timestamp: 0 });
    pipeline.updateMask(uploadMask(canvas), 'alpha', true, frame);
    pipeline.renderFrame(frame);
    const expected = pixels(canvas);
    frame.close();

    expect(output).toHaveLength(1);
    const actual = pixels(output[0]);
    expect(actual.every((value, i) => value === expected[i])).toBe(true);
    output.forEach((videoFrame) => videoFrame.close());
    pipeline.cleanup();
    await transformer.destroy();
    expect(calls).toEqual(['init', 'segment', 'destroy']);
  });

  it('drops frames that arrive while the backend is busy', async () => {
    const { backend, calls, pending } = createBackend();
    const { transformer, output, transform } = await createTransformer(backend);

    // As the canvas.captureStream() fallback does, without waiting for the first
    const first = transform(0);
    await transform(1);
    expect(calls).toEqual(['init', 'segment']);
    pending[0].finish();
    await first;
    expect(output.map((frame) => frame.timestamp)).toEqual([0]);

    const third = transform(2);
    pending[1].finish();
    await third;
    expect(output.map((frame) => frame.timestamp)).toEqual([0, 2]);
    output.forEach((frame) => frame.close());
    await transformer.destroy();
  });

  it('segments one frame when several waited for the first to render', async () => {
    const { backend, calls, pending } = createBackend();
    const { transformer, output, transform } = await createTransformer(backend);
    transformer.isFirstFrame = true;
    const rendered: VideoFrameRequestCallback[] = [];
    vi.spyOn(transformer.inputVideo!, 'requestVideoFrameCallback').mockImplementation((callback) =>
      rendered.push(callback),
    );

    const transforming = [transform(0), transform(1)];
    rendered.forEach((callback) =>
      callback(0, { expectedDisplayTime: 0, presentationTime: 0 } as VideoFrameCallbackMetadata),
    );
    await transforming[1];
    expect(calls).toEqual(['init', 'segment']);
    pending[0].finish();
    await transforming[0];
    output.forEach((frame) => frame.close());
    await transformer.destroy();
  });

  it('waits for a pending segmentation before destroying the backend', async () => {
    const { backend, calls, pending } = createBackend();
    const { transformer, output, transform } = await createTransformer(backend);

    const transforming = transform(0);
    const destroying = transformer.destroy();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(calls).toEqual(['init', 'segment']);

    pending[0].finish();
    await Promise.all([transforming, destroying]);
    expect(calls).toEqual(['init', 'segment', 'destroy']);
    expect(output).toHaveLength(0);
  });

  it('keeps outputting frames when segmentation fails', async () => {
    const { backend, pending } = createBackend();
    const { transformer, output, transform } = await createTransformer(backend);

    const failing = transform(0);
    pending[0].fail(new Error('segmentation failed'));
    await failing;
    const next = transform(1);
    pending[1].finish();
    await next;

    expect(output.map((frame) => frame.timestamp)).toEqual([0, 1]);
    output.forEach((frame) => frame.close());
    await transformer.destroy();
  });

  it('composites with the previous mask when the backend has none', async () => {
    const { backend, pending } = createBackend();
    const { transformer, output, transform } = await createTransformer(backend);

    const first = transform(0);
    pending[0].finish();
    await first;
    const second = transform(1);
    pending[1].finishWithoutMask();
    await second;

    expect(output).toHaveLength(2);
    const expected = pixels(output[0]);
    expect(pixels(output[1]).every((value, i) => value === expected[i])).toBe(true);
    output.forEach((frame) => frame.close());
    await transformer.destroy();
  });

  it('composites in the same task when the backend is synchronous', async () => {
    let texture: WebGLTexture;
    const { transformer, output, transform } = await createTransformer({
      init: async ({ canvas }) => {
        texture = uploadMask(canvas);
      },
      segment: (_frame, _timestampMs, done) => done({ texture, isBackground: true }),
      destroy: () => {},
    });

    const transforming = transform(0);
    expect(output).toHaveLength(1);
    await transforming;
    output.forEach((frame) => frame.close());
    await transformer.destroy();
  });

  it('uses the mask before the callback returns', async () => {
    const { backend, pending } = createBackend();
    const { transformer, output, transform } = await createTransformer(backend);
    const updateMask = vi.spyOn(transformer.gl!, 'updateMask');

    const transforming = transform(0);
    pending[0].finish();
    expect(updateMask).toHaveBeenCalledTimes(1);

    await transforming;
    pending[0].finish();
    expect(updateMask).toHaveBeenCalledTimes(1);
    output.forEach((frame) => frame.close());
    await transformer.destroy();
  });

  it('keeps outputting frames when a synchronous backend throws', async () => {
    const { transformer, output, transform } = await createTransformer({
      init: async () => {},
      segment: () => {
        throw new Error('segmentation failed');
      },
      destroy: () => {},
    });

    await transform(0);
    await transform(1);

    expect(output.map((frame) => frame.timestamp)).toEqual([0, 1]);
    output.forEach((frame) => frame.close());
    await transformer.destroy();
  });
});

describe('MediaPipeSegmenter', () => {
  it("hands over MediaPipe's own texture while it is valid", async () => {
    const texture = {} as WebGLTexture;
    let isValid = false;
    vi.spyOn(vision.FilesetResolver, 'forVisionTasks').mockResolvedValue({} as never);
    vi.spyOn(vision.ImageSegmenter, 'createFromOptions').mockResolvedValue({
      segmentForVideo: (
        _frame: VideoFrame,
        _timestampMs: number,
        callback: vision.ImageSegmenterCallback,
      ) => {
        isValid = true;
        callback({
          confidenceMasks: [{ getAsWebGLTexture: () => texture }],
          close: () => {
            isValid = false;
          },
        } as unknown as vision.ImageSegmenterResult);
      },
      close: () => {},
    } as unknown as vision.ImageSegmenter);
    const segmenter = new MediaPipeSegmenter();
    await segmenter.init({ canvas: new OffscreenCanvas(2, 2), maskBlending: 'alpha' });

    const done = vi.fn(() => expect(isValid).toBe(true));
    segmenter.segment({} as VideoFrame, 0, done);

    expect(done.mock.calls).toEqual([[{ texture, isBackground: false }]]);
    expect(isValid).toBe(false);
    await segmenter.destroy();
    vi.restoreAllMocks();
  });

  it.each([
    {
      name: 'the deprecated options',
      options: {
        segmenterOptions: { delegate: 'CPU' as const },
        assetPaths: { tasksVisionFileSet: '/wasm', modelAssetPath: '/model.tflite' },
      },
    },
    {
      name: 'a segmenter',
      options: {
        segmenter: new MediaPipeSegmenter({
          tasksVisionFileSet: '/wasm',
          modelAssetPath: '/model.tflite',
          baseOptions: { delegate: 'CPU' },
        }),
        segmenterOptions: { delegate: 'GPU' as const },
        assetPaths: { tasksVisionFileSet: '/ignored', modelAssetPath: '/ignored' },
      },
    },
  ])('is configured by $name', async ({ options }) => {
    const forVisionTasks = vi
      .spyOn(vision.FilesetResolver, 'forVisionTasks')
      .mockResolvedValue({} as never);
    const createFromOptions = vi
      .spyOn(vision.ImageSegmenter, 'createFromOptions')
      .mockResolvedValue({ close: () => {} } as unknown as vision.ImageSegmenter);
    const { transformer } = BackgroundProcessor({ mode: 'background-blur', ...options });

    await transformer.init({
      outputCanvas: new OffscreenCanvas(64, 36),
      inputElement: document.createElement('video'),
    });

    expect(forVisionTasks).toHaveBeenCalledWith('/wasm');
    expect(createFromOptions.mock.calls[0][1].baseOptions).toEqual({
      modelAssetPath: '/model.tflite',
      delegate: 'CPU',
    });
    await transformer.destroy();
    vi.restoreAllMocks();
  });

  it('segments with an imageSegmenter set on a running transformer', async () => {
    const createImageSegmenter = () => ({
      segmentForVideo: vi.fn(
        (_frame: VideoFrame, _timestampMs: number, callback: vision.ImageSegmenterCallback) =>
          callback({ close: () => {} } as unknown as vision.ImageSegmenterResult),
      ),
      close: vi.fn(),
    });
    const initial = createImageSegmenter();
    const replacement = createImageSegmenter();
    vi.spyOn(vision.FilesetResolver, 'forVisionTasks').mockResolvedValue({} as never);
    vi.spyOn(vision.ImageSegmenter, 'createFromOptions').mockResolvedValue(
      initial as unknown as vision.ImageSegmenter,
    );
    const canvas = new OffscreenCanvas(64, 36);
    canvas.getContext('2d')!.fillRect(0, 0, 64, 36);
    const transformer = new BackgroundTransformer({ blurRadius: 10 });
    await transformer.init({
      outputCanvas: new OffscreenCanvas(64, 36),
      inputElement: document.createElement('video'),
    });
    transformer.isFirstFrame = false;
    const controller = {
      enqueue: (output: VideoFrame) => output.close(),
    } as TransformStreamDefaultController<VideoFrame>;

    transformer.imageSegmenter = replacement as unknown as vision.ImageSegmenter;
    await transformer.transform(new VideoFrame(canvas, { timestamp: 0 }), controller);
    await transformer.destroy();

    expect(initial.segmentForVideo).not.toHaveBeenCalled();
    expect(replacement.segmentForVideo).toHaveBeenCalledTimes(1);
    expect(replacement.close).toHaveBeenCalledTimes(1);
    vi.restoreAllMocks();
  });
});
