import { createProgram, createShader, glsl } from '../utils';
import { vertexShaderSource } from './vertexShader';

// Fragment shader source for compositing
export const compositeFragmentShader = glsl`#version 300 es
  precision mediump float;
  in vec2 texCoords;
  uniform sampler2D background;
  uniform bool disableBackground;
  uniform sampler2D frame;
  uniform sampler2D mask;
  uniform bool maskIsAlpha;
  uniform bool maskIsBackground;
  // The alpha values that become fully background (x) and fully person (y). The full range,
  // 0 to 1, blends by the alpha as it is.
  uniform vec2 alphaRange;
  out vec4 fragColor;
  
  void main() {
    vec4 frameTex = texture(frame, texCoords);

    if (disableBackground) {
      fragColor = frameTex;
    } else {
      vec4 bgTex = texture(background, texCoords);

      float maskVal = texture(mask, texCoords).r;

      if (maskIsAlpha) {
        // The person's alpha: soft values (hair, motion, uncertain edges) blend the frame into
        // the background in proportion.
        float alpha = maskIsBackground ? 1.0 - maskVal : maskVal;
        if (alphaRange.x < alphaRange.y && (alphaRange.x > 0.0 || alphaRange.y < 1.0)) {
          alpha = smoothstep(alphaRange.x, alphaRange.y, alpha);
        }
        fragColor = mix(bgTex, vec4(frameTex.rgb, 1.0), alpha);
      } else {
        // A feathered binary mask, cut where it crosses 0.5.
        float background = maskIsBackground ? maskVal : 1.0 - maskVal;
        // Compute screen-space gradient to detect edge sharpness
        float grad = length(vec2(dFdx(maskVal), dFdy(maskVal)));

        float edgeSoftness = 2.0; // higher = softer

        // Create a smooth edge around binary transition
        float smoothAlpha = smoothstep(0.5 - grad * edgeSoftness, 0.5 + grad * edgeSoftness, background);

        // Optional: preserve frame alpha, or override as fully opaque
        vec4 blended = mix(bgTex, vec4(frameTex.rgb, 1.0), 1.0 - smoothAlpha);
        fragColor = blended;
      }
    }
  
  }
`;

/**
 * Create the composite shader program
 */
export function createCompositeProgram(gl: WebGL2RenderingContext) {
  const vertexShader = createShader(gl, gl.VERTEX_SHADER, vertexShaderSource());
  const compositeShader = createShader(gl, gl.FRAGMENT_SHADER, compositeFragmentShader);

  const compositeProgram = createProgram(gl, vertexShader, compositeShader);

  // Get attribute and uniform locations
  const attribLocations = {
    position: gl.getAttribLocation(compositeProgram, 'position'),
  };

  const uniformLocations = {
    mask: gl.getUniformLocation(compositeProgram, 'mask')!,
    frame: gl.getUniformLocation(compositeProgram, 'frame')!,
    background: gl.getUniformLocation(compositeProgram, 'background')!,
    disableBackground: gl.getUniformLocation(compositeProgram, 'disableBackground')!,
    maskIsAlpha: gl.getUniformLocation(compositeProgram, 'maskIsAlpha')!,
    maskIsBackground: gl.getUniformLocation(compositeProgram, 'maskIsBackground')!,
    alphaRange: gl.getUniformLocation(compositeProgram, 'alphaRange')!,
    stepWidth: gl.getUniformLocation(compositeProgram, 'u_stepWidth')!,
  };

  return {
    program: compositeProgram,
    vertexShader,
    fragmentShader: compositeShader,
    attribLocations,
    uniformLocations,
  };
}
