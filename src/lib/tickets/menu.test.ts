import { describe, expect, it } from 'vitest';
import {
  applyMenuChange,
  menuBody,
  menuNames,
  MenuRefused,
  parseChoiceData,
  parseMenu,
  parseMenuChange,
  type MenuChange,
} from './menu';
import {
  defaultChoices,
  defaultMenu,
  menuOf,
} from '../../../tests/helpers/menu';

const row = (extra: Record<string, unknown> = {}) => ({
  id: 'a1',
  category: 'protein',
  position: 0,
  data: { category: 'protein', displayName: 'Al Pastor' },
  ...extra,
});

describe('menu choices', () => {
  it('parses self-describing entries and drops empty descriptions', () => {
    expect(
      parseChoiceData({
        category: 'side',
        displayName: '  Grilled jalapeños ',
        description: 'Hot.',
      }),
    ).toEqual({
      category: 'side',
      displayName: 'Grilled jalapeños',
      description: 'Hot.',
    });
    const plain = parseChoiceData({
      category: 'protein',
      displayName: 'Asada',
      description: '  ',
    });
    expect(plain).toEqual({ category: 'protein', displayName: 'Asada' });
    expect(Object.isFrozen(plain)).toBe(true);
  });

  it.each([
    [null, 'Invalid'],
    [{ category: 'topping', displayName: 'Salsa' }, 'Choose'],
    [{ category: 'protein', displayName: '' }, '1–40'],
    [{ category: 'protein', displayName: 'x'.repeat(41) }, '1–40'],
    [{ category: 'protein', displayName: 'Mint\nChip' }, '1–40'],
    [{ category: 'protein', displayName: 3 }, 'text'],
    [
      {
        category: 'protein',
        displayName: 'Pastor',
        description: 'x'.repeat(201),
      },
      '200',
    ],
  ])('rejects choice data %j', (value, message) => {
    expect(() => parseChoiceData(value)).toThrow(message);
  });

  it('requires the jsonb category to match its row', () => {
    expect(() =>
      parseMenu({ revision: 0, choices: [row({ category: 'side' })] }),
    ).toThrow('does not match');
  });

  it('groups by category in position order and round-trips the wire shape', () => {
    const menu = parseMenu({
      revision: 4,
      choices: [
        row({
          id: 'b',
          position: 1,
          data: { category: 'protein', displayName: 'B' },
        }),
        row({
          id: 'a',
          position: 0,
          data: { category: 'protein', displayName: 'A' },
        }),
        row({
          id: 'c',
          category: 'side',
          data: { category: 'side', displayName: 'Grilled onions' },
        }),
      ],
    });
    expect(menu.revision).toBe(4);
    expect(menuNames(menu, 'protein')).toEqual(['A', 'B']);
    expect(menuNames(menu, 'side')).toEqual(['Grilled onions']);
    expect(parseMenu(JSON.parse(JSON.stringify(menuBody(menu))))).toEqual(menu);
    expect(Object.isFrozen(menu.protein)).toBe(true);
  });

  it.each([
    [{ revision: -1, choices: [] }, 'revision'],
    [{ revision: 0 }, 'Invalid menu'],
    [{ revision: 0, choices: [row(), row()] }, 'Duplicate'],
    [
      {
        revision: 0,
        choices: [
          row(),
          row({
            id: 'a2',
            data: { category: 'protein', displayName: 'AL PASTOR' },
          }),
        ],
      },
      'twice',
    ],
    [{ revision: 0, choices: [row({ id: 'no spaces!' })] }, 'ID'],
    [{ revision: 0, choices: [row({ position: -1 })] }, 'position'],
  ])('rejects menu %j', (value, message) => {
    expect(() => parseMenu(value)).toThrow(message);
  });

  it('validates admin changes before anything is written', () => {
    expect(
      parseMenuChange({
        command: 'add',
        revision: 2,
        category: 'side',
        displayName: ' Grilled jalapeños ',
        description: '',
      }),
    ).toEqual({
      command: 'add',
      revision: 2,
      category: 'side',
      displayName: 'Grilled jalapeños',
    });
    for (const bad of [
      { command: 'add', revision: 0, category: 'topping', displayName: 'X' },
      { command: 'edit', revision: 0, id: 'a1', displayName: '' },
      { command: 'move', revision: 0, id: 'a1', direction: 'left' },
      { command: 'remove', revision: '0', id: 'a1' },
      { command: 'drop', revision: 0 },
      null,
    ])
      expect(() => parseMenuChange(bad)).toThrow();
  });

  describe('applying changes', () => {
    const apply = (change: MenuChange, menu = defaultMenu) =>
      parseMenu({
        revision: menu.revision + 1,
        choices: applyMenuChange(menu, change, () => 'new-id'),
      });

    it('adds to the end, edits in place and renumbers after removal', () => {
      const added = apply({
        command: 'add',
        category: 'protein',
        displayName: 'Al Pastor',
        description: 'Spit-roasted.',
      });
      expect(menuNames(added, 'protein')).toEqual([
        ...defaultChoices.protein,
        'Al Pastor',
      ]);
      expect(added.protein.at(-1)).toMatchObject({
        id: 'new-id',
        position: 4,
      });
      const edited = apply(
        { command: 'edit', id: 'protein-1', displayName: 'Pollo' },
        added,
      );
      expect(menuNames(edited, 'protein')[1]).toBe('Pollo');
      const removed = apply({ command: 'remove', id: 'protein-0' }, edited);
      expect(removed.protein.map((c) => c.position)).toEqual([0, 1, 2, 3]);
      expect(menuNames(removed, 'protein')[0]).toBe('Pollo');
    });

    it('moves a choice one place and refuses moving past either end', () => {
      const moved = apply({ command: 'move', id: 'side-1', direction: 'up' });
      expect(menuNames(moved, 'side')).toEqual([
        'Grilled peppers',
        'Grilled onions',
      ]);
      expect(() =>
        apply({ command: 'move', id: 'side-0', direction: 'up' }),
      ).toThrow('already first');
      expect(() =>
        apply({ command: 'move', id: 'protein-3', direction: 'down' }),
      ).toThrow('already last');
    });

    it('refuses duplicates, missing choices and removing the last protein', () => {
      expect(() =>
        apply({ command: 'add', category: 'protein', displayName: 'asada' }),
      ).toThrow(MenuRefused);
      expect(() =>
        apply({ command: 'edit', id: 'protein-1', displayName: 'Asada' }),
      ).toThrow('already a protein');
      expect(
        menuNames(
          apply({ command: 'edit', id: 'protein-0', displayName: 'ASADA' }),
          'protein',
        )[0],
      ).toBe('ASADA');
      expect(() => apply({ command: 'remove', id: 'gone' })).toThrow(
        'no longer on the menu',
      );
      const lean = menuOf({ protein: ['Asada'], side: ['Grilled onions'] });
      expect(() => apply({ command: 'remove', id: 'protein-0' }, lean)).toThrow(
        'at least one protein',
      );
      expect(apply({ command: 'remove', id: 'side-0' }, lean).side).toEqual([]);
    });
  });
});
