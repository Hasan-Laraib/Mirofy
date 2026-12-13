// The exporter registry: format name -> (document, diagramType) =>
// {content, extension, dropped}.
//
// It lives in its own module rather than in drawio.mjs because the Mermaid
// exporter reuses drawio.mjs's `toGraph` and `lossReport`; a map in drawio.mjs
// that also imported mermaid.mjs would make the two modules import each other.

import { toDrawio, toExcalidraw } from './drawio.mjs';
import { toMermaid } from './mermaid.mjs';
import { toPptx } from './pptx.mjs';

export const EXPORTERS = Object.freeze({
  drawio: toDrawio, excalidraw: toExcalidraw, mermaid: toMermaid, pptx: toPptx,
});
