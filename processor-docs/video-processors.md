# Video Processors

This document covers the video track processors available in `@livekit/track-processors`.

## BackgroundProcessor

The `BackgroundProcessor` is a prebuilt video processor that supports blurring the background of a user's local video or replacing it with a virtual background image. It can be switched between modes on the fly.

### Available modes

- `BackgroundProcessor({ mode: 'background-blur', blurRadius: 10 })` — Blur the background with an optional blur radius (defaults to 10)
- `BackgroundProcessor({ mode: 'virtual-background', imagePath: "http://path.to/image.png" })` — Replace the background with an image
- `BackgroundProcessor({ mode: 'disabled' })` — Passthrough mode, no effect applied (useful for avoiding switching artifacts, see below)

### Browser support

Before using `BackgroundProcessor`, check for browser compatibility:

```ts
import {
  BackgroundProcessor,
  supportsBackgroundProcessors,
  supportsModernBackgroundProcessors,
} from '@livekit/track-processors';

if (!supportsBackgroundProcessors()) {
  throw new Error('This browser does not support background processors');
}

if (supportsModernBackgroundProcessors()) {
  console.log('This browser supports modern APIs that are more performant');
}
```

### Usage

The simplest approach is to create a processor and attach it to a local video track:

```ts
import { BackgroundProcessor } from '@livekit/track-processors';

const videoTrack = await createLocalVideoTrack();
const processor = BackgroundProcessor({ mode: 'background-blur' });
await videoTrack.setProcessor(processor);
room.localParticipant.publishTrack(videoTrack);
```

### Mask blending

By default the segmenter's confidence that a pixel is the person is used as that pixel's opacity (`maskBlending: 'alpha'`). This keeps soft edges such as hair. Parts of the frame the model is unsure about show as partly transparent rather than being cut to one side.

Pass `maskBlending: 'binary'` to treat each pixel as either the person or the background, with a feathered edge between them:

```ts
const processor = BackgroundProcessor({ mode: 'background-blur', maskBlending: 'binary' });
```

The option is read when the processor is created and cannot be changed with `switchTo`.

#### Remapping the confidence

With `alpha` blending, things the model is only partly sure of, such as objects behind the person, can show through faintly. `alphaRange: [low, high]` remaps the confidence before it is used as opacity: a pixel at or below `low` is fully background, one at or above `high` is fully the person, and those between ramp smoothly, so hair stays soft.

```ts
const processor = BackgroundProcessor({ mode: 'virtual-background', imagePath, alphaRange: [0.15, 0.85] });
```

The default is `[0, 1]`, which uses the confidence as it is. The range can be changed on a running processor. An update replaces the background settings it leaves out, so pass them along:

```ts
await processor.updateTransformerOptions({ imagePath, alphaRange: [0.3, 0.7] });
```

### Temporal smoothing

The model's edge can wander from frame to frame even when the person sits still, which shows as a shimmer around hair and shoulders. `temporalSmoothing: true` blends each mask with the previous one, more where the picture is still and less where it moves, so the edge holds still without trailing behind movement.

```ts
const processor = BackgroundProcessor({ mode: 'background-blur', temporalSmoothing: true });
```

It is off by default. The option is read when the processor is created and cannot be changed with `switchTo`.

### Choosing the segmentation model

The `segmenter` option sets the model that separates the person from the background. The default is MediaPipe's selfie segmenter, on the GPU in the processor's WebGL context, loaded from a CDN. To configure it, for example to host its files yourself, pass a `MediaPipeSegmenter`:

```ts
import { BackgroundProcessor, MediaPipeSegmenter } from '@livekit/track-processors';

const processor = BackgroundProcessor({
  mode: 'background-blur',
  segmenter: new MediaPipeSegmenter({
    tasksVisionFileSet: '/mediapipe/wasm',
    modelAssetPath: '/mediapipe/selfie_segmenter.tflite',
    baseOptions: { delegate: 'GPU' },
  }),
});
```

Give each processor its own segmenter. The option is read when the processor is created and cannot be changed with `switchTo`.

The `assetPaths` and `segmenterOptions` options are deprecated. They still configure the default model, but are ignored when `segmenter` is set. To migrate, pass the two `assetPaths` to `MediaPipeSegmenter` as above, and `segmenterOptions` as its `baseOptions`.

#### Writing your own segmenter

To use another model or runtime, implement `SegmentationBackend`:

```ts
import { BackgroundProcessor, type SegmentationBackend } from '@livekit/track-processors';

let gl: WebGL2RenderingContext;
let maskTexture: WebGLTexture;

const segmenter: SegmentationBackend = {
  async init({ canvas }) {
    // Load the model. Masks go to the processor in a texture in this canvas's WebGL2 context.
    gl = canvas.getContext('webgl2') as WebGL2RenderingContext;
    maskTexture = gl.createTexture()!;
  },
  segment(frame, timestampMs, done) {
    const person = runMyModel(frame); // e.g. a 256×144 Float32Array, 1 for the person
    gl.bindTexture(gl.TEXTURE_2D, maskTexture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16F, 256, 144, 0, gl.RED, gl.FLOAT, person);
    done({ texture: maskTexture });
  },
  destroy() {
    // Release the model. The processor may call `init` again later.
  },
};

const processor = BackgroundProcessor({ mode: 'background-blur', segmenter });
```

- The mask's red channel is the person's opacity: 1 for the person, 0 for the background. For a model that outputs the background instead, call `done({ texture: maskTexture, isBackground: true })`. `maskBlending`, `alphaRange` and `temporalSmoothing` apply to it as they do to the default model's.
- `done` uses the texture before it returns, so the texture can be reused or released right after. Call `done()` without a mask to keep using the previous one.
- `done` can be called before `segment` returns or later, for a model that runs asynchronously: `runMyModel(frame).then((person) => done(upload(person)), (error) => done(undefined, error))`. The video waits for it, so always call it, also on failure. The processor never segments two frames at once, and a segmenter slower than the camera lowers the frame rate.
- The segmenter shares the WebGL2 context with the processor. Restore any state you change other than bindings and the current program, and don't release the context in `destroy`, as some runtimes do on cleanup.

### Avoiding visual artifacts when toggling

Calling `videoTrack.setProcessor()` / `videoTrack.stopProcessor()` on demand can produce visual artifacts during the switch. A better approach is to initialize the processor in `disabled` mode up front and use `switchTo()` to toggle effects. This avoids artifacts entirely:

```ts
const videoTrack = await createLocalVideoTrack();
const processor = BackgroundProcessor({ mode: 'disabled' });
await videoTrack.setProcessor(processor);
room.localParticipant.publishTrack(videoTrack);

async function enableBlur(radius) {
  await processor.switchTo({ mode: 'background-blur', blurRadius: radius });
}

async function disableBlur() {
  await processor.switchTo({ mode: 'disabled' });
}
```

## Developing your own video processor

### Architecture overview

```mermaid
flowchart LR
    A[Camera\nMediaStreamTrack] --> B[ProcessorWrapper]
    B -->|VideoFrame| C[Transformer<br>e.g. BackgroundTransformer]
    C -->|Transformed<br>VideoFrame| B
    B --> D[Processed<br>MediaStreamTrack]
    D --> E[Published to SFU]
```

Video processors in this package are built on two layers:

1. **`ProcessorWrapper`** — Handles the plumbing of intercepting a video track's frames, passing them through a transformer, and producing a processed output track. It manages browser compatibility (using `MediaStreamTrackProcessor`/`MediaStreamTrackGenerator` where available, with a `canvas.captureStream()` fallback).

2. **A Transformer** (e.g., `BackgroundTransformer`) — Implements the actual frame-by-frame processing logic.

> **Note:** You don't have to follow this `Transformer` + `ProcessorWrapper` pattern. You can implement the `TrackProcessor` interface directly if you prefer. However, using `ProcessorWrapper` is convenient because it abstracts away the `MediaStreamTrack` → `VideoFrame` → transformer → `VideoFrame` → `MediaStreamTrack` conversion, which most use cases don't need to worry about.

To create a custom video processor using `ProcessorWrapper`, instantiate it with your own transformer:

```ts
import { ProcessorWrapper } from '@livekit/track-processors';

const pipeline = new ProcessorWrapper(new MyCustomTransformer(options));
```

### Available base transformers

- **BackgroundTransformer** — Can blur the background, replace it with a virtual background image, or operate in a disabled passthrough state. The model that finds the person is [pluggable](#choosing-the-segmentation-model), so using another one doesn't need a new transformer.
