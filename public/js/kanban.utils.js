/**
 * -------------------------------------------------------------------------
 * GLPI Kanban Plugin
 * -------------------------------------------------------------------------
 *
 * Pure helpers of the Kanban board.
 *
 * This file has no DOM dependency: the browser loads it before kanban.js and
 * the Node test runner requires it directly, so the board behaviour can be
 * covered without a browser.
 *
 * @package   Plugin Kanban
 * @author    Leewan Meneses
 * @license   GPL-2.0+
 * -------------------------------------------------------------------------
 */
(function (root, factory) {
   const api = factory();
   if (typeof module === 'object' && module.exports) {
      module.exports = api;
   } else {
      root.KanbanUtils = api;
   }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
   'use strict';

   /**
    * Order the statuses for the board columns.
    *
    * The configured order is a list of status ids. Ids that do not exist in
    * `statuses` are ignored, duplicates never repeat a column, and statuses
    * missing from the order (a status added by a newer GLPI) are appended in
    * native order so they never disappear from the board.
    *
    * @param {Object} statuses Map of status id => status data
    * @param {Array}  order    Configured status id order
    * @returns {Array<Array>}  List of [id, status] pairs
    */
   function getOrderedStatusEntries(statuses, order) {
      const source = statuses || {};
      const configured = Array.isArray(order) ? order : [];
      const entries = [];
      const seen = new Set();

      for (const rawId of configured) {
         const id = String(rawId);
         if (Object.prototype.hasOwnProperty.call(source, id) && !seen.has(id)) {
            entries.push([id, source[id]]);
            seen.add(id);
         }
      }

      for (const [id, status] of Object.entries(source)) {
         if (!seen.has(id)) {
            entries.push([id, status]);
         }
      }

      return entries;
   }

   /**
    * Numeric sort key for SLA progress: percent elapsed, or null when the
    * ticket has no SLA (such tickets always sink to the bottom).
    */
   function slaSortKey(ticket) {
      if (ticket.sla_progress && ticket.sla_progress.status !== 'no_sla') {
         return ticket.sla_progress.percent || 0;
      }
      return null;
   }

   /**
    * Sort tickets by a sort value string (e.g. "date_DESC", "priority_ASC").
    *
    * The base comparison is ascending, so ASC keeps it and DESC flips it:
    * priority_DESC is Very High first, date_DESC is newest first and
    * sla_DESC is closest to expiry (most elapsed) first. "default" (or an
    * empty value) returns the tickets in the order they arrived, which is
    * how a column sort is cleared.
    */
   function sortTicketsByValue(tickets, sortValue) {
      const sorted = [...(tickets || [])];
      if (!sortValue || sortValue === 'default') {
         return sorted;
      }

      const [sortBy, sortOrder] = String(sortValue).split('_');
      const direction = sortOrder === 'ASC' ? 1 : -1;

      sorted.sort((a, b) => {
         let cmp = 0;
         switch (sortBy) {
            case 'priority':
               cmp = (a.priority || 0) - (b.priority || 0);
               break;
            case 'status_duration':
               cmp = new Date(a.date_mod || 0) - new Date(b.date_mod || 0);
               break;
            case 'sla': {
               const keyA = slaSortKey(a);
               const keyB = slaSortKey(b);
               if (keyA === null || keyB === null) {
                  // No SLA sinks to the bottom in either direction.
                  return keyA === keyB ? 0 : (keyA === null ? 1 : -1);
               }
               cmp = keyA - keyB;
               break;
            }
            case 'date':
            default:
               cmp = new Date(a.date || 0) - new Date(b.date || 0);
               break;
         }
         return direction * cmp;
      });

      return sorted;
   }

   // GLPI ticket statuses whose SLA clock has stopped for good
   // (Ticket::SOLVED / Ticket::CLOSED). They are excluded from the SLA
   // indicators: a resolved ticket is neither on time nor overdue anymore.
   const ARCHIVE_STATUS_IDS = ['5', '6'];

   /**
    * Summarize SLA indicators over the visible columns.
    *
    * @param {Object} ticketsByStatus Map of status id => tickets
    * @param {Set}    hiddenColumns   Status ids currently hidden
    * @returns {{withSla: number, slaOnTime: number, slaOverdue: number,
    *            slaPercent: number|null}} slaPercent is null when no visible
    *            ticket has an SLA, so the UI can show "—" instead of 100%.
    */
   function summarizeSla(ticketsByStatus, hiddenColumns) {
      let withSla = 0;
      let slaOnTime = 0;
      let slaOverdue = 0;

      for (const [statusId, tickets] of Object.entries(ticketsByStatus || {})) {
         if (hiddenColumns && hiddenColumns.has(statusId)) continue;
         if (ARCHIVE_STATUS_IDS.includes(String(statusId))) continue;
         for (const ticket of tickets || []) {
            if (ARCHIVE_STATUS_IDS.includes(String(ticket.status))) continue;
            const sla = ticket.sla_progress || null;
            if (sla && sla.status && sla.status !== 'no_sla') {
               withSla++;
               if (sla.status === 'overdue' || (sla.percent || 0) >= 100) {
                  slaOverdue++;
               } else {
                  slaOnTime++;
               }
            }
         }
      }

      return {
         withSla,
         slaOnTime,
         slaOverdue,
         slaPercent: withSla > 0 ? Math.round((slaOnTime / withSla) * 100) : null,
      };
   }

   return { getOrderedStatusEntries, sortTicketsByValue, summarizeSla };
});
