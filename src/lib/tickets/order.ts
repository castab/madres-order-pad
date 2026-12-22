import {
  parseTicket,
  parseLine,
  parsePlate,
  parseReference,
  cleanCustomerName,
  checkOrderSize,
  maxPlates,
  maxQuantity,
  totalTacos,
  tacosByProtein,
  lineKey,
  sortToppings,
  toppingNote,
  type LineEditor,
  type OrderTicket,
  type Plate,
  type TacoLine,
} from './ticket';
import { menuNames, type ChoiceCategory, type Menu } from './menu';
export { totalTacos, tacosByProtein, maxPlates, maxQuantity, lineKey };
export { toppings, toppingNote, sortToppings } from './ticket';
export type { Protein, Side, TacoLine, Plate, LineEditor } from './ticket';

export interface LinePosition {
  readonly plate: number;
  readonly line: number;
}
export interface OrderDraft {
  readonly name: string;
  readonly reference?: string;
  readonly plates: readonly Plate[];
  /** The plate that receives the next taco line. */
  readonly activePlate: number;
  readonly editor: LineEditor;
  /** The saved line being changed in the editor, if any. */
  readonly editing?: LinePosition;
  readonly submittedTicketId?: string;
}

export function emptyEditor(): LineEditor {
  return { protein: '', quantity: 1 };
}
export function emptyPlate(): Plate {
  return { lines: [], sides: [] };
}

/** True while the editor holds a new line or an edit that is not saved yet. */
export function hasPendingLine(draft: OrderDraft): boolean {
  return (
    draft.editing !== undefined ||
    draft.editor.protein !== '' ||
    draft.editor.quantity !== 1
  );
}

/** Tacos the order would print now: saved lines plus a complete new line. */
export function draftTacos(draft: OrderDraft): number {
  const extra =
    draft.editing === undefined && draft.editor.protein
      ? draft.editor.quantity
      : 0;
  const editingDelta =
    draft.editing !== undefined && draft.editor.protein
      ? draft.editor.quantity -
        draft.plates[draft.editing.plate].lines[draft.editing.line].quantity
      : 0;
  return totalTacos(draft.plates) + extra + editingDelta;
}

/** The same per-protein counts as `draftTacos`, for the tally breakdown. */
export function draftTacosByProtein(
  draft: OrderDraft,
): readonly { readonly protein: string; readonly count: number }[] {
  const plates = draft.plates.map((plate, p) => ({
    lines: plate.lines.map((line, l) =>
      draft.editing?.plate === p &&
      draft.editing.line === l &&
      draft.editor.protein
        ? { protein: draft.editor.protein, quantity: draft.editor.quantity }
        : line,
    ),
  }));
  if (draft.editing === undefined && draft.editor.protein)
    plates.push({
      lines: [
        { protein: draft.editor.protein, quantity: draft.editor.quantity },
      ],
    });
  return tacosByProtein(plates);
}

function unsubmitted(draft: OrderDraft): OrderDraft {
  const valid = parseDraft(draft);
  if (valid.submittedTicketId)
    throw new Error('This order is already submitted.');
  return valid;
}

/** Cancel a new line or discard an edit without touching saved lines. */
export function cancelLine(draft: OrderDraft): OrderDraft {
  return parseDraft({ ...draft, editor: emptyEditor(), editing: undefined });
}

/** Load a saved line into the editor; an unfinished new line is never lost. */
export function editLine(
  draft: OrderDraft,
  plate: number,
  line: number,
): OrderDraft {
  const valid = parseDraft(draft);
  if (
    valid.submittedTicketId ||
    (valid.editing?.plate === plate && valid.editing.line === line) ||
    (valid.editing === undefined && hasPendingLine(valid))
  )
    return valid;
  const saved = valid.plates[plate]?.lines[line];
  if (!Number.isInteger(plate) || !Number.isInteger(line) || !saved)
    throw new Error('Invalid taco line being edited.');
  return parseDraft({
    ...valid,
    editor: saved,
    editing: { plate, line },
    activePlate: plate,
  });
}

/** True when the editor still matches the saved line it is editing. */
export function editUnchanged(draft: OrderDraft): boolean {
  if (!draft.editing) return false;
  const saved = draft.plates[draft.editing.plate].lines[draft.editing.line];
  return (
    saved.protein === draft.editor.protein &&
    saved.quantity === draft.editor.quantity
  );
}

/** Adds `line` to `lines`, merging it into the same protein and toppings. */
function mergeLine(
  lines: readonly TacoLine[],
  line: TacoLine,
): readonly TacoLine[] {
  const index = lines.findIndex((l) => lineKey(l) === lineKey(line));
  if (index < 0) return [...lines, line];
  const quantity = lines[index].quantity + line.quantity;
  if (quantity > maxQuantity)
    throw new Error(
      `A line can hold at most ${maxQuantity} ${lineName(line)} tacos.`,
    );
  return lines.map((l, i) => (i === index ? { ...l, quantity } : l));
}

function withLimits(draft: OrderDraft): OrderDraft {
  try {
    return parseDraft(draft);
  } catch (error) {
    throw new Error(
      `${(error as Error).message} Cancel the current line to print this order.`,
    );
  }
}

/** Save the editor's line to its plate, merging tacos of the same protein. */
export function commitLine(draft: OrderDraft): OrderDraft {
  const valid = unsubmitted(draft);
  if (!valid.editor.protein) throw new Error('To add tacos: choose a protein.');
  const line = parseLine(valid.editor);
  const editing = valid.editing;
  const target = editing ? editing.plate : valid.activePlate;
  const linesFor = (lines: readonly TacoLine[]): readonly TacoLine[] => {
    if (!editing) return mergeLine(lines, line);
    const others = lines.filter((_, i) => i !== editing.line);
    return others.some((l) => lineKey(l) === lineKey(line))
      ? mergeLine(others, line)
      : lines.map((l, i) => (i === editing.line ? line : l));
  };
  const plates = valid.plates.map((plate, i) =>
    i === target ? { ...plate, lines: linesFor(plate.lines) } : plate,
  );
  return withLimits({
    ...valid,
    plates,
    editor: emptyEditor(),
    editing: undefined,
  });
}

/** "Asada" or "Asada, no onion": names a line apart from the protein's others. */
export function lineName(line: Pick<TacoLine, 'protein' | 'without'>): string {
  const note = toppingNote(line.without);
  return note ? `${line.protein}, ${note.toLowerCase()}` : line.protein;
}

/**
 * Add one taco of `protein`, without the toppings in `without`, to the active
 * plate, merging with the line that has the same toppings. A line left in the
 * editor by an older draft is saved first; an edit is dropped.
 */
export function addTaco(
  draft: OrderDraft,
  protein: string,
  without: readonly string[] = [],
): OrderDraft {
  const valid = unsubmitted(draft);
  const settled =
    valid.editor.protein && !valid.editing
      ? commitLine(valid)
      : cancelLine(valid);
  const line = parseLine({ protein, quantity: 1, without });
  return parseDraft({
    ...settled,
    plates: settled.plates.map((plate, i) =>
      i === settled.activePlate
        ? { ...plate, lines: mergeLine(plate.lines, line) }
        : plate,
    ),
  });
}

/** Change a saved line's quantity by `amount`, keeping it between 1 and the limit. */
export function changeLineQuantity(
  draft: OrderDraft,
  plate: number,
  line: number,
  amount: number,
): OrderDraft {
  const valid = unsubmitted(draft);
  const saved = valid.plates[plate]?.lines[line];
  if (!saved) throw new Error('Invalid taco line being changed.');
  const quantity = saved.quantity + amount;
  if (quantity < 1) return valid;
  if (quantity > maxQuantity)
    throw new Error(
      `A line can hold at most ${maxQuantity} ${lineName(saved)} tacos.`,
    );
  return parseDraft({
    ...valid,
    plates: valid.plates.map((p, i) =>
      i === plate
        ? {
            ...p,
            lines: p.lines.map((l, j) => (j === line ? { ...l, quantity } : l)),
          }
        : p,
    ),
  });
}

/** Change a saved line's left-off toppings, merging if that combination exists on its plate. */
export function changeLineToppings(
  draft: OrderDraft,
  plate: number,
  line: number,
  without: readonly string[],
): OrderDraft {
  const valid = unsubmitted(draft);
  const saved = valid.plates[plate]?.lines[line];
  if (!saved) throw new Error('Invalid taco line being changed.');
  const next = parseLine({
    protein: saved.protein,
    quantity: saved.quantity,
    without,
  });
  if (lineKey(next) === lineKey(saved)) return valid;
  const linesFor = (lines: readonly TacoLine[]): readonly TacoLine[] => {
    const others = lines.filter((_, i) => i !== line);
    return others.some((l) => lineKey(l) === lineKey(next))
      ? mergeLine(others, next)
      : lines.map((l, i) => (i === line ? next : l));
  };
  return parseDraft({
    ...valid,
    plates: valid.plates.map((p, i) =>
      i === plate ? { ...p, lines: linesFor(p.lines) } : p,
    ),
  });
}

/** Split `count` tacos off a saved line with different toppings, merging into a matching line. */
export function splitLineToppings(
  draft: OrderDraft,
  plate: number,
  line: number,
  without: readonly string[],
  count = 1,
): OrderDraft {
  const valid = unsubmitted(draft);
  const saved = valid.plates[plate]?.lines[line];
  if (!saved) throw new Error('Invalid taco line being changed.');
  if (!Number.isInteger(count) || count < 1)
    throw new Error('Split quantity must be a whole number.');
  const split = parseLine({
    protein: saved.protein,
    quantity: Math.min(count, saved.quantity),
    without,
  });
  if (lineKey(split) === lineKey(saved)) return valid;
  if (count >= saved.quantity)
    return changeLineToppings(valid, plate, line, without);
  const linesFor = (lines: readonly TacoLine[]): readonly TacoLine[] =>
    mergeLine(
      lines.map((l, i) =>
        i === line ? { ...l, quantity: l.quantity - count } : l,
      ),
      split,
    );
  return parseDraft({
    ...valid,
    plates: valid.plates.map((p, i) =>
      i === plate ? { ...p, lines: linesFor(p.lines) } : p,
    ),
  });
}

export type PlateToppingState = 'on' | 'off' | 'mixed';

/** Whether every line on `plate` keeps `topping`, leaves it off, or is mixed. */
export function plateToppingState(
  plate: Pick<Plate, 'lines'>,
  topping: string,
): PlateToppingState {
  if (!plate.lines.length) return 'on';
  const offCount = plate.lines.filter((line) =>
    line.without?.includes(topping),
  ).length;
  if (offCount === 0) return 'on';
  if (offCount === plate.lines.length) return 'off';
  return 'mixed';
}

/**
 * Toggle one topping across every taco line on `plate`, preserving each line’s
 * other topping customizations. Leaves the topping off unless every line on the
 * plate already leaves it off, merging any lines that become identical.
 */
export function togglePlateTopping(
  draft: OrderDraft,
  plate: number,
  topping: string,
): OrderDraft {
  const valid = unsubmitted(draft);
  const target = valid.plates[plate];
  if (!target) throw new Error('Invalid plate.');
  if (!target.lines.length) return valid;
  const restore = target.lines.every((line) => line.without?.includes(topping));
  const lines = target.lines.reduce<readonly TacoLine[]>((acc, line) => {
    const current = line.without ?? [];
    const without = restore
      ? current.filter((name) => name !== topping)
      : current.includes(topping)
        ? current
        : [...current, topping];
    const next = parseLine({
      protein: line.protein,
      quantity: line.quantity,
      without,
    });
    return mergeLine(acc, next);
  }, []);
  const clearEdit = valid.editing?.plate === plate;
  return parseDraft({
    ...valid,
    plates: valid.plates.map((p, i) => (i === plate ? { ...p, lines } : p)),
    editor: clearEdit ? emptyEditor() : valid.editor,
    editing: clearEdit ? undefined : valid.editing,
  });
}

/** Set every taco line on `plate` to the same left-off toppings, merging matching lines. */
export function setPlateToppings(
  draft: OrderDraft,
  plate: number,
  without: readonly string[],
): OrderDraft {
  const valid = unsubmitted(draft);
  const target = valid.plates[plate];
  if (!target) throw new Error('Invalid plate.');
  if (!target.lines.length) return valid;
  const lines = target.lines.reduce<readonly TacoLine[]>((acc, line) => {
    const next = parseLine({
      protein: line.protein,
      quantity: line.quantity,
      without,
    });
    return mergeLine(acc, next);
  }, []);
  const clearEdit = valid.editing?.plate === plate;
  return parseDraft({
    ...valid,
    plates: valid.plates.map((p, i) => (i === plate ? { ...p, lines } : p)),
    editor: clearEdit ? emptyEditor() : valid.editor,
    editing: clearEdit ? undefined : valid.editing,
  });
}

export function removeLine(
  draft: OrderDraft,
  plate: number,
  line: number,
): OrderDraft {
  const valid = unsubmitted(draft);
  if (!valid.plates[plate]?.lines[line])
    throw new Error('Invalid taco line being removed.');
  const editing = valid.editing;
  return parseDraft({
    ...valid,
    plates: valid.plates.map((p, i) =>
      i === plate ? { ...p, lines: p.lines.filter((_, j) => j !== line) } : p,
    ),
    editor:
      editing?.plate === plate && editing.line === line
        ? emptyEditor()
        : valid.editor,
    editing:
      editing?.plate !== plate
        ? editing
        : editing.line === line
          ? undefined
          : editing.line > line
            ? { plate, line: editing.line - 1 }
            : editing,
  });
}

/** Turn a side on or off for one plate; it applies to every taco on it. */
export function togglePlateSide(
  draft: OrderDraft,
  plate: number,
  side: string,
): OrderDraft {
  const valid = unsubmitted(draft);
  const target = valid.plates[plate];
  if (!target) throw new Error('Invalid plate.');
  const sides = target.sides.includes(side)
    ? target.sides.filter((s) => s !== side)
    : [...target.sides, side];
  return parseDraft({
    ...valid,
    plates: valid.plates.map((p, i) => (i === plate ? { ...p, sides } : p)),
  });
}

/**
 * Start another plate. A complete new line goes to the current plate first;
 * an edit must be saved or cancelled, and the current plate needs tacos.
 */
export function addPlate(draft: OrderDraft): OrderDraft {
  let valid = unsubmitted(draft);
  if (valid.editing) throw new Error('Save or cancel the line first.');
  if (valid.editor.protein) valid = commitLine(valid);
  if (!valid.plates[valid.activePlate].lines.length)
    throw new Error(
      `Add tacos to plate ${valid.activePlate + 1} before starting another.`,
    );
  if (valid.plates.length >= maxPlates)
    throw new Error(`An order can contain at most ${maxPlates} plates.`);
  return parseDraft({
    ...valid,
    plates: [...valid.plates, emptyPlate()],
    activePlate: valid.plates.length,
    editor: emptyEditor(),
  });
}

/**
 * Choose the plate for new lines; ignored while a saved line is being edited.
 * A complete new line stays with the plate it was built for.
 */
export function selectPlate(draft: OrderDraft, plate: number): OrderDraft {
  let valid = parseDraft(draft);
  if (valid.submittedTicketId || valid.editing) return valid;
  if (!valid.plates[plate]) throw new Error('Invalid plate.');
  if (plate === valid.activePlate) return valid;
  if (valid.editor.protein) valid = commitLine(valid);
  return parseDraft({ ...valid, activePlate: plate });
}

/** Remove a plate with its lines and sides; the last plate is emptied instead. */
export function removePlate(draft: OrderDraft, plate: number): OrderDraft {
  const valid = unsubmitted(draft);
  if (!valid.plates[plate]) throw new Error('Invalid plate.');
  const plates =
    valid.plates.length === 1
      ? [emptyPlate()]
      : valid.plates.filter((_, i) => i !== plate);
  const shift = (index: number) =>
    index > plate ? index - 1 : Math.min(index, plates.length - 1);
  const editing = valid.editing;
  const dropEdit = editing?.plate === plate;
  return parseDraft({
    ...valid,
    plates,
    activePlate: valid.plates.length === 1 ? 0 : shift(valid.activePlate),
    editor: dropEdit ? emptyEditor() : valid.editor,
    editing:
      !editing || dropEdit
        ? undefined
        : { plate: shift(editing.plate), line: editing.line },
  });
}

/** Move a saved line to another plate, where it takes that plate's sides. */
export function moveLine(
  draft: OrderDraft,
  plate: number,
  line: number,
  toPlate: number,
): OrderDraft {
  const valid = unsubmitted(draft);
  if (valid.editing) throw new Error('Save or cancel the line first.');
  const moving = valid.plates[plate]?.lines[line];
  if (!moving || !valid.plates[toPlate] || toPlate === plate)
    throw new Error('Invalid taco line being moved.');
  return parseDraft({
    ...valid,
    plates: valid.plates.map((p, i) =>
      i === plate
        ? { ...p, lines: p.lines.filter((_, j) => j !== line) }
        : i === toPlate
          ? { ...p, lines: mergeLine(p.lines, moving) }
          : p,
    ),
  });
}

/**
 * Puts each plate's lines and sides in current menu order; names no longer on
 * the menu keep their order at the end. Lines keep their order during an edit
 * so the edited position stays valid.
 */
export function orderByMenu(draft: OrderDraft, menu: Menu): OrderDraft {
  const rank = (category: ChoiceCategory) => {
    const names = menuNames(menu, category);
    return (name: string) => {
      const index = names.indexOf(name);
      return index < 0 ? names.length : index;
    };
  };
  const protein = rank('protein');
  const side = rank('side');
  // The usual taco leads, then fewer toppings left off, then a fixed order.
  const toppingOrder = (a: TacoLine, b: TacoLine) =>
    (a.without?.length ?? 0) - (b.without?.length ?? 0) ||
    toppingNote(a.without).localeCompare(toppingNote(b.without));
  return parseDraft({
    ...draft,
    plates: draft.plates.map((plate) => ({
      lines: draft.editing
        ? plate.lines
        : [...plate.lines].sort(
            (a, b) =>
              protein(a.protein) - protein(b.protein) || toppingOrder(a, b),
          ),
      sides: [...plate.sides].sort((a, b) => side(a) - side(b)),
    })),
  });
}

function choiceKeys(draft: OrderDraft): Set<string> {
  const keys = new Set<string>();
  for (const plate of draft.plates) {
    for (const { protein } of plate.lines) keys.add(`protein:${protein}`);
    for (const side of plate.sides) keys.add(`side:${side}`);
  }
  if (draft.editor.protein) keys.add(`protein:${draft.editor.protein}`);
  return keys;
}

/** Menu names that `after` uses and `before` did not; only these must be on the current menu. */
export function newChoices(
  before: OrderDraft,
  after: OrderDraft,
): readonly { readonly category: ChoiceCategory; readonly name: string }[] {
  const old = choiceKeys(before);
  return [...choiceKeys(after)]
    .filter((key) => !old.has(key))
    .map((key) => {
      const colon = key.indexOf(':');
      return {
        category: key.slice(0, colon) as ChoiceCategory,
        name: key.slice(colon + 1),
      };
    });
}

/** Printing and preview use the same prospective order without changing the editor. */
export function prepareDraftForPrint(draft: OrderDraft): OrderDraft {
  const valid = parseDraft(draft);
  const committed = hasPendingLine(valid) ? commitLine(valid) : valid;
  const plates = committed.plates.filter((plate) => plate.lines.length);
  if (!plates.length) throw new Error('Choose a protein to start your order.');
  const prepared = parseDraft({ ...committed, plates, activePlate: 0 });
  // The largest possible reference gives the widest blank-name label.
  draftTicket(
    prepared,
    'I'.repeat(100),
    '2000-01-01T00:00:00.000Z',
    String(Number.MAX_SAFE_INTEGER),
  );
  return prepared;
}

export function newDraft(): OrderDraft {
  return parseDraft({
    name: '',
    plates: [emptyPlate()],
    activePlate: 0,
    editor: emptyEditor(),
  });
}

/** Drafts may hold an incomplete editor and empty plates; saved lines are complete. */
export function parseDraft(value: unknown): OrderDraft {
  if (!value || typeof value !== 'object')
    throw new Error('Invalid order draft.');
  const v = value as OrderDraft;
  const name = cleanCustomerName(v.name, false);
  const reference =
    v.reference === undefined ? undefined : parseReference(v.reference);
  if (
    !Array.isArray(v.plates) ||
    v.plates.length < 1 ||
    v.plates.length > maxPlates
  )
    throw new Error(`An order can contain 1–${maxPlates} plates.`);
  const plates = Object.freeze(
    Array.from(v.plates, (p: unknown) => parsePlate(p, true)),
  );
  checkOrderSize(plates);
  if (
    !Number.isInteger(v.activePlate) ||
    v.activePlate < 0 ||
    v.activePlate >= plates.length
  )
    throw new Error('Invalid active plate.');
  let editing: LinePosition | undefined;
  if (v.editing !== undefined) {
    const { plate, line } = (v.editing ?? {}) as LinePosition;
    if (
      !Number.isInteger(plate) ||
      !Number.isInteger(line) ||
      !plates[plate]?.lines[line]
    )
      throw new Error('Invalid taco line being edited.');
    editing = Object.freeze({ plate, line });
  }
  if (
    v.submittedTicketId !== undefined &&
    (typeof v.submittedTicketId !== 'string' ||
      !v.submittedTicketId ||
      v.submittedTicketId.length > 100)
  )
    throw new Error('Invalid submitted ticket.');
  if (v.submittedTicketId && !reference)
    throw new Error('Submitted orders need an assigned reference.');
  return Object.freeze({
    name,
    reference,
    plates,
    activePlate: v.activePlate,
    editor: parseLine(v.editor, true),
    editing,
    submittedTicketId: v.submittedTicketId,
  });
}

export function draftTicket(
  draft: OrderDraft,
  id: string,
  createdAt: string,
  reference = draft.reference,
): OrderTicket {
  const valid = parseDraft(draft);
  if (hasPendingLine(valid))
    throw new Error('Add or cancel the taco line before printing.');
  return parseTicket({
    schema: 2,
    id,
    createdAt,
    reference,
    customerName: valid.name,
    plates: valid.plates,
  });
}
