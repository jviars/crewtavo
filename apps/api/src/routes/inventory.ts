/**
 * Inventory (Apps → Inventory - Crewtavo): Install and Uninstall, and a purchase order's paper: its
 * PDF, and sending it to the supplier (services/purchaseOrders.ts). Everything else (locations,
 * stock, moves, counts, restock levels, suppliers and orders) is read and saved from the pages
 * themselves, under the database's own rules (supabase/migrations/20261210100000_inventory.sql).
 */
import { ADMINS, OFFICE } from "@crewtavo/core";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { requireCompany, requireUser } from "../lib/auth";
import { appUrl, dbError, HttpError, param, readJson } from "../lib/http";
import { reportError } from "../lib/monitoring";
import { Busy, TookTooLong } from "../pdf/threads";
import { loadPurchaseOrder, purchaseOrderPdf, sendPurchaseOrder } from "../services/purchaseOrders";
import { msg } from "@crewtavo/core/i18n";

export const inventory = new Hono<AppEnv>();

/** Inventory on its Apps page: Install and Uninstall (public.trade_app_set_enabled). */
inventory.post("/inventory/enabled", requireUser, requireCompany(ADMINS, "apps"), async (c) => {
  const body = await readJson(c, z.object({ enabled: z.boolean() }));
  const { error } = await c.var.db.rpc("trade_app_set_enabled", { p_company: c.var.companyId, p_app: "inventory", p_enabled: body.enabled });
  if (error) throw dbError(error);
  return c.json({ enabled: body.enabled });
});

/** Making a PDF can be busy or slow, and sending can fail: worded for the person waiting on it. */
const trouble =
  (route: string, otherwise: string) =>
  (error: unknown): never => {
    if (error instanceof HttpError) throw error;
    if (error instanceof Busy) throw new HttpError(503, "Lots of PDFs are being made right now. Wait a minute, then try again.");
    reportError(error, { route });
    if (error instanceof TookTooLong) throw new HttpError(500, msg("This order took too long to make into a PDF. Try again in a minute."));
    throw new HttpError(500, otherwise);
  };

/** A purchase order as a PDF on the business's template, for the office to print, save or send itself. */
inventory.get("/purchase-orders/:id/pdf", requireUser, requireCompany(OFFICE, "job_costs"), async (c) => {
  const order = await loadPurchaseOrder(c.var.db, c.var.companyId, param(c, "id"));
  const made = await purchaseOrderPdf(c.env, c.var.companyId, order).catch(trouble("purchase order pdf", "Something went wrong making the order's PDF. Try again."));
  return c.body(new Uint8Array(made.pdf), 200, {
    "Content-Type": "application/pdf",
    "Content-Disposition": `inline; filename="${made.name}"`,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
});

/**
 * Email a purchase order to its supplier from the business's email, with its PDF attached: to the
 * supplier's address, or `to`; `message` in place of the usual first line. A draft becomes sent.
 */
inventory.post("/purchase-orders/:id/send", requireUser, requireCompany(OFFICE, "job_costs"), async (c) => {
  const id = param(c, "id");
  const body = await readJson(c, z.object({ to: z.string().trim().max(200).nullish(), message: z.string().max(2000).nullish() }));
  const sent = await sendPurchaseOrder({ env: c.env, db: c.var.db, companyId: c.var.companyId, baseUrl: appUrl(c) }, id, body).catch(trouble("purchase order send", "Something went wrong sending the order. Try again."));
  return c.json(sent);
});
