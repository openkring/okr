import { describe, expect, it } from 'vitest';

import { WhiteboardModel } from '@okr/shared-models';

import { BOARD_IMAGE_MARGIN, boardFileName, boardImageBounds, boardListRows, boardMailLink, wrapText } from './whiteboard-export.util';
import { BLANK_WHITEBOARD, SWOT_WHITEBOARD } from './whiteboard-templates';
import { createItem, createNote } from './whiteboard.util';

const measure = (text: string): number => text.length * 10;
const LABELS = { field: 'Feld', name: 'Name', description: 'Beschreibung', url: 'Link' };

describe('boardImageBounds', () => {
  it('shows the whole template, also when it is empty', () => {
    expect(boardImageBounds(SWOT_WHITEBOARD, [])).toEqual({ x: 0, y: 0, w: 1600, h: 1000 });
    expect(boardImageBounds(SWOT_WHITEBOARD, [{ x: 10, y: 10, w: 50, h: 50 }])).toEqual({ x: 0, y: 0, w: 1600, h: 1000 });
  });

  it('includes an item that sticks out of the template', () => {
    expect(boardImageBounds(SWOT_WHITEBOARD, [{ x: 1550, y: 0, w: 200, h: 40 }]).w).toBe(1750);
  });

  it('cuts the blank wall to its items', () => {
    const m = BOARD_IMAGE_MARGIN;
    expect(boardImageBounds(BLANK_WHITEBOARD, [{ x: 100, y: 200, w: 60, h: 40 }, { x: 300, y: 250, w: 100, h: 50 }]))
      .toEqual({ x: 100 - m, y: 200 - m, w: 300 + 2 * m, h: 100 + 2 * m });
  });
});

describe('wrapText', () => {
  it('keeps a short text and its line breaks', () => {
    expect(wrapText('ab cd', 100, measure)).toEqual(['ab cd']);
    expect(wrapText('ab\ncd', 100, measure)).toEqual(['ab', 'cd']);
    expect(wrapText('', 100, measure)).toEqual(['']);
  });

  it('moves words to the next line and cuts a word that is too long', () => {
    expect(wrapText('eins zwei', 50, measure)).toEqual(['eins', 'zwei']);
    expect(wrapText('a abcdefg', 30, measure)).toEqual(['a', 'abc', 'def', 'g']);
  });
});

describe('boardListRows', () => {
  it('lists notes by field and position, without drawings', () => {
    const board = new WhiteboardModel('t');
    board.items = [
      createNote(900, 600, 'Risiko'), createNote(10, 300, 'unten'), createItem('drawing', 0, 0, '', 'd1'),
      { ...createNote(10, 20, 'oben'), description: 'Text', url: 'https://a.ch' },
    ];
    const texts = { 'swot-strengths': 'Stärken', 'swot-threats': 'Gefahren' };
    expect(boardListRows(board, SWOT_WHITEBOARD, texts, LABELS)).toEqual([
      ['Feld', 'Name', 'Beschreibung', 'Link'],
      ['Stärken', 'oben', 'Text', 'https://a.ch'],
      ['Stärken', 'unten', '', ''],
      ['Gefahren', 'Risiko', '', ''],
    ]);
  });

  it('lists an icon only when something was written on it', () => {
    const board = new WhiteboardModel('t');
    const icon = createItem('icon', 0, 0, '', '', '', 'star');
    board.items = [icon, { ...icon, key: 'k2', text: 'Idee' }];
    expect(boardListRows(board, BLANK_WHITEBOARD, {}, LABELS).slice(1)).toEqual([['Idee', '', '']]);
  });

  it('has no field column on the blank wall', () => {
    const board = new WhiteboardModel('t');
    board.items = [createNote(0, 0, 'a')];
    expect(boardListRows(board, BLANK_WHITEBOARD, {}, LABELS)).toEqual([['Name', 'Beschreibung', 'Link'], ['a', '', '']]);
  });
});

describe('boardFileName', () => {
  it('makes a file name from the board name', () => {
    expect(boardFileName('Übersicht 2027 / Vorstand')).toBe('ubersicht-2027-vorstand');
    expect(boardFileName(' ?! ')).toBe('whiteboard');
  });
});

describe('boardMailLink', () => {
  it('encodes subject and text', () => {
    expect(boardMailLink('A & B', 'x\ny?')).toBe('mailto:?subject=A%20%26%20B&body=x%0Ay%3F');
  });
});
