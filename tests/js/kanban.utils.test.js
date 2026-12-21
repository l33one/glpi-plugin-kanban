'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { getOrderedStatusEntries } = require('../../public/js/kanban.utils.js');

const nativeStatuses = {
   1: { name: 'New' },
   2: { name: 'Assigned' },
   3: { name: 'Planned' },
   4: { name: 'Pending' },
   5: { name: 'Solved' },
   6: { name: 'Closed' },
};

function ids(entries) {
   return entries.map(([id]) => id);
}

// Regression for #5: Object.entries() enumerates integer-like keys in numeric
// order, so the board ignored the order configured by the administrator.
test('respects the configured order instead of the numeric key order', () => {
   assert.deepEqual(ids(getOrderedStatusEntries(nativeStatuses, [4, 3, 1, 2, 5, 6])), [
      '4',
      '3',
      '1',
      '2',
      '5',
      '6',
   ]);
   assert.deepEqual(ids(getOrderedStatusEntries(nativeStatuses, [6, 5, 4, 3, 2, 1])), [
      '6',
      '5',
      '4',
      '3',
      '2',
      '1',
   ]);
});

// GLPI 11 adds the approval status (10). It is not in the order saved by an
// installation upgraded from GLPI 10, but it must still get a column.
test('appends statuses missing from the configured order', () => {
   const statuses = { ...nativeStatuses, 10: { name: 'Approval' } };

   assert.deepEqual(ids(getOrderedStatusEntries(statuses, [2, 1])), ['2', '1', '3', '4', '5', '6', '10']);
   assert.deepEqual(ids(getOrderedStatusEntries(statuses, [1, 2, 3, 4, 5, 6])), [
      '1',
      '2',
      '3',
      '4',
      '5',
      '6',
      '10',
   ]);
});

test('falls back to the native order when no order is configured', () => {
   const expected = ['1', '2', '3', '4', '5', '6'];

   assert.deepEqual(ids(getOrderedStatusEntries(nativeStatuses, undefined)), expected);
   assert.deepEqual(ids(getOrderedStatusEntries(nativeStatuses, null)), expected);
   assert.deepEqual(ids(getOrderedStatusEntries(nativeStatuses, 'not-an-array')), expected);
   assert.deepEqual(ids(getOrderedStatusEntries(nativeStatuses, [])), expected);
});

test('ignores duplicate and unknown ids in the configured order', () => {
   assert.deepEqual(ids(getOrderedStatusEntries(nativeStatuses, [1, 1, 99, 2, '2'])), [
      '1',
      '2',
      '3',
      '4',
      '5',
      '6',
   ]);
});

test('handles an empty board without throwing', () => {
   assert.deepEqual(getOrderedStatusEntries({}, [1, 2]), []);
   assert.deepEqual(getOrderedStatusEntries(undefined, [1, 2]), []);
});

test('returns the status objects untouched', () => {
   const entries = getOrderedStatusEntries(nativeStatuses, [2]);
   const index = entries.findIndex(([id]) => id === '2');

   assert.equal(entries[index][1], nativeStatuses[2]);
   assert.deepEqual(Object.keys(nativeStatuses), ['1', '2', '3', '4', '5', '6']);
});

// Regression for #21: the base comparison was already descending and the
// ASC/DESC flip inverted it again, so "Priority (High to Low)" sorted low
// first. GLPI priorities run 1 (Very low) to 6 (Major).
const { sortTicketsByValue, summarizeSla } = require('../../public/js/kanban.utils.js');

const priorityTickets = [
   { id: 1, priority: 5 }, // Very high
   { id: 2, priority: 4 }, // High
   { id: 3, priority: 3 }, // Medium
   { id: 4, priority: 6 }, // Major
];

test('priority_DESC sorts Very High first, priority_ASC the inverse', () => {
   assert.deepEqual(sortTicketsByValue(priorityTickets, 'priority_DESC').map(t => t.id), [4, 1, 2, 3]);
   assert.deepEqual(sortTicketsByValue(priorityTickets, 'priority_ASC').map(t => t.id), [3, 2, 1, 4]);
});

test('date_DESC is newest first and date_ASC is oldest first', () => {
   const tickets = [
      { id: 1, date: '2026-12-20 10:00:00' },
      { id: 2, date: '2026-12-21 10:00:00' },
      { id: 3, date: '2026-12-19 10:00:00' },
   ];
   assert.deepEqual(sortTicketsByValue(tickets, 'date_DESC').map(t => t.id), [2, 1, 3]);
   assert.deepEqual(sortTicketsByValue(tickets, 'date_ASC').map(t => t.id), [3, 1, 2]);
});

test('sla_DESC is closest to expiry first and no-SLA tickets sink last', () => {
   const tickets = [
      { id: 1, sla_progress: { status: 'active', percent: 40 } },
      { id: 2, sla_progress: { status: 'no_sla', percent: 0 } },
      { id: 3, sla_progress: { status: 'overdue', percent: 100 } },
   ];
   assert.deepEqual(sortTicketsByValue(tickets, 'sla_DESC').map(t => t.id), [3, 1, 2]);
   assert.deepEqual(sortTicketsByValue(tickets, 'sla_ASC').map(t => t.id), [1, 3, 2]);
});

test('default order keeps the arrival order and does not mutate the input', () => {
   const sorted = sortTicketsByValue(priorityTickets, 'default');
   assert.deepEqual(sorted.map(t => t.id), [1, 2, 3, 4]);
   assert.deepEqual(priorityTickets.map(t => t.id), [1, 2, 3, 4]);
   assert.deepEqual(sortTicketsByValue(priorityTickets, '').map(t => t.id), [1, 2, 3, 4]);
});

// Regression for #22: solved/closed tickets counted as SLA overdue and an
// empty board reported "Within SLA 100%".
test('summarizeSla excludes solved and closed tickets', () => {
   const board = {
      1: [{ status: 1, sla_progress: { status: 'active', percent: 50 } }],
      5: [{ status: 5, sla_progress: { status: 'overdue', percent: 100 } }],
      6: [{ status: 6, sla_progress: { status: 'overdue', percent: 100 } }],
   };
   const summary = summarizeSla(board, new Set());
   assert.equal(summary.withSla, 1);
   assert.equal(summary.slaOverdue, 0);
   assert.equal(summary.slaPercent, 100);
});

test('summarizeSla returns a null percent when nothing has an SLA', () => {
   assert.equal(summarizeSla({}, new Set()).slaPercent, null);
   const board = { 1: [{ status: 1, sla_progress: { status: 'no_sla', percent: 0 } }] };
   assert.equal(summarizeSla(board, new Set()).slaPercent, null);
});

test('summarizeSla ignores hidden columns', () => {
   const board = {
      1: [{ status: 1, sla_progress: { status: 'overdue', percent: 100 } }],
      2: [{ status: 2, sla_progress: { status: 'active', percent: 10 } }],
   };
   const summary = summarizeSla(board, new Set(['1']));
   assert.equal(summary.slaOverdue, 0);
   assert.equal(summary.slaPercent, 100);
});
