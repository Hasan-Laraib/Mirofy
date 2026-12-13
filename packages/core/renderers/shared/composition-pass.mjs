// The shared composition pass (row 4.11): one declared table of which
// composition gates apply to which diagram type, and why any is exempt.
//
// The drift this ends was real and already present. Four renderers called
// all seven composition gates; `sequence` called six, silently missing
// `cleanEndpointSideProblems`. Nothing recorded whether that was a decision
// or an oversight, and nothing would have noticed a second one.
//
// So the table below is the source of truth, and composition-pass.test.mjs
// checks the renderers against it. A gate dropped from a renderer now fails
// the build; a gate that genuinely does not apply must be declared here WITH
// A REASON, which is the difference between an exemption and a gap.

import { DIAGRAM_TYPES } from './diagram-types.mjs';

/** Every composition gate, by the exported name each renderer calls. */
export const COMPOSITION_GATES = Object.freeze([
  'cleanEndpointSideProblems',
  'cleanFlowProblems',
  'cleanCrossingProblems',
  'cleanAmbiguousCorridorProblems',
  'cleanBorderRunProblems',
  'cleanRouteRhythmProblems',
  'cleanLabelRouteClearanceProblems',
]);

/**
 * The diagram types that render: the registry's, re-exported so the
 * composition test checks every registered renderer rather than a copy.
 */
export { DIAGRAM_TYPES };

const TIMELINE_DERIVED_ROUTES = 'A timeline relationship is a route the renderer derives between two markers whose '
  + 'x is a date: there is no fromSide/toSide, route, via, channel or label offset in the schema, so the '
  + 'author has nothing to adjust and a route gate would report geometry no document can change.';

/**
 * Declared exemptions: `diagramType -> { gate: reason }`.
 *
 * A reason is required, not decorative. "This gate does not apply" is a
 * claim about the diagram's geometry, and writing it down is what separates
 * a considered exemption from a gate someone forgot to wire up.
 *
 * @type {Readonly<Record<string, Readonly<Record<string, string>>>>}
 */
export const COMPOSITION_EXEMPTIONS = Object.freeze({
  sequence: Object.freeze({
    cleanEndpointSideProblems:
      'Sequence messages run horizontally between fixed lifelines at an authored `y`. '
      + 'There is no fromSide/toSide to honour -- the schema has no such field and the '
      + 'renderer never reads one -- so the gate would have nothing to check.',
  }),
  timeline: Object.freeze({
    // The seven gates check ROUTES an author can steer: sides, channels, via
    // points, label offsets. A timeline has none of those -- the schema has no
    // routing field -- so a failure would ask the author to fix geometry only
    // the renderer controls. Its own placement rules (labels never overlap,
    // leaders never pass under a label) are asserted in timeline-layout.test.mjs.
    cleanEndpointSideProblems: TIMELINE_DERIVED_ROUTES,
    cleanFlowProblems: TIMELINE_DERIVED_ROUTES,
    cleanCrossingProblems: TIMELINE_DERIVED_ROUTES,
    cleanAmbiguousCorridorProblems: TIMELINE_DERIVED_ROUTES,
    cleanBorderRunProblems: TIMELINE_DERIVED_ROUTES,
    cleanRouteRhythmProblems: TIMELINE_DERIVED_ROUTES,
    cleanLabelRouteClearanceProblems: TIMELINE_DERIVED_ROUTES,
  }),
  waterfall: Object.freeze({
    // Waterfall span links ARE routed, and run cleanCrossingProblems and
    // cleanRouteRhythmProblems on the routes the renderer chooses; the
    // renderer also refuses a link it cannot route clear of every bar,
    // duration label, error glyph and overrun tick between its rows. The
    // gates below judge things a waterfall link does not have.
    cleanEndpointSideProblems:
      'A waterfall link leaves its source bar and enters its target bar on sides the renderer picks from the two bars\' '
      + 'times and the rows between them; the schema has no fromSide/toSide field, so there is no authored side to honour.',
    cleanFlowProblems:
      'Waterfall rows are ordered by the span tree and bars sit at their times, so a link may run up or down and left or '
      + 'right; there is no authored flow direction for a link to go against.',
    cleanAmbiguousCorridorProblems:
      'Waterfall links run along row boundaries and free columns chosen per link; there are no authored channels or via '
      + 'points that two unrelated links could be told to share.',
    cleanBorderRunProblems:
      'A waterfall has no frames, groups or segments: there is no border for a link to run along.',
    cleanLabelRouteClearanceProblems:
      'Waterfall link labels are not drawn (they live on the relationship: focus, passport, tooltip), so there is no '
      + 'label for a route to crowd; clearance from the duration labels that ARE drawn is enforced by the link router.',
  }),
});

/**
 * The gates a given diagram type is expected to run.
 *
 * @param {string} diagramType
 * @returns {string[]}
 */
export function expectedGates(diagramType) {
  const exempt = COMPOSITION_EXEMPTIONS[diagramType] ?? {};
  return COMPOSITION_GATES.filter((gate) => !(gate in exempt));
}

/**
 * Why a gate is exempt for a diagram type, or null when it is not exempt.
 *
 * @param {string} diagramType
 * @param {string} gate
 * @returns {string|null}
 */
export function exemptionReason(diagramType, gate) {
  return COMPOSITION_EXEMPTIONS[diagramType]?.[gate] ?? null;
}
