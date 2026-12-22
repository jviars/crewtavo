/**
 * Tavo copying a quote as a new draft, or as a template: "Copy as new draft" and "Save as template"
 * on the quote's page, both through the database's duplicate_quote. A copy for another client is the
 * same function, as a quote from a template is. Nothing is sent.
 */
import { localDate, SALES } from "@crewtavo/core";
import { z } from "zod";
import { settingsAs } from "../lib/companySettings";
import { duplicateQuote } from "../services/quoteOptions";
import { repeatsAs } from "./quotes";
import { companyArg, friendly, one, requireRole, tool, type AnyTool } from "./tool";

export const copyQuoteTools = {
  copy_quote: tool({
    description:
      "Copy a quote as a new draft for the same client, or for another one (client_id), or save it as a quote template (template_name). Its lines, options, message, discount, deposit and how often it repeats come along, at the prices it had; add-ons start unchosen. Then change it with update_quote and send it with send_quote. Nothing is sent. To start from a template, use create_quote with template_id.",
    input: z.object({
      quote_id: z.uuid(),
      client_id: z.uuid().optional().describe("Who it's for, when that's another client."),
      property_id: z.uuid().optional().describe("Which of that client's properties the work is at."),
      title: z.string().trim().min(1).max(200).optional(),
      template_name: z.string().trim().min(1).max(200).optional().describe("Save it as a template by this name instead."),
      ...companyArg,
    }),
    area: "quotes",
    beta: true,
    run: async (ctx, a) => {
      requireRole(ctx, SALES, "sales");
      if (a.template_name && (a.client_id || a.property_id || a.title)) throw new Error("A template has no client, and template_name is its title: leave out client_id, property_id and title.");
      const from = await one(
        ctx.db
          .from("quotes")
          .select("id, title, is_template, client_id, property_id, tax_rate, message, work_kind, change_order_for, promo_code_id, client:clients(tax_exempt)")
          .eq("id", a.quote_id)
          .eq("company_id", ctx.companyId)
          .maybeSingle(),
        "That quote",
      );
      if (from.is_template) throw new Error("That's a quote template. Start a quote from it with create_quote (template_id and client_id).");
      if (a.template_name) {
        const { data, error } = await ctx.db.rpc("duplicate_quote", { p_quote: from.id, p_template_name: a.template_name });
        if (error) throw new Error(friendly(error.message));
        const made = await one(ctx.db.from("quotes").select("id, title, total").eq("id", data).maybeSingle(), "The template");
        return { template_id: made.id, title: made.title, total: made.total, ...(from.message && { note: "Its message to the client came along: check that it names nobody." }) };
      }

      // Everything about who it's for is checked before there's a copy.
      const clientId = a.client_id ?? from.client_id;
      const another = clientId !== from.client_id;
      const elsewhere = another || (a.property_id !== undefined && a.property_id !== from.property_id);
      const client = another ? await one(ctx.db.from("clients").select("id, tax_exempt").eq("id", clientId!).eq("company_id", ctx.companyId).maybeSingle(), "That client") : null;
      if (a.property_id) await one(ctx.db.from("properties").select("id").eq("id", a.property_id).eq("client_id", clientId!).eq("company_id", ctx.companyId).maybeSingle(), "That client's property");
      const patch: { title?: string; work_kind?: string; tax_rate?: number } = {};
      // An exempt client's quote carries no tax; the next client's is the company's, as on a new quote.
      // (The other way round, the database takes the tax off an exempt client's.)
      if (from.client?.tax_exempt && client && !client.tax_exempt) patch.tax_rate = Number(((await settingsAs(ctx.db, ctx.companyId)) as { default_tax_rate?: number }).default_tax_rate ?? 0);

      let id: string;
      if (elsewhere) {
        const { data, error } = await ctx.db.rpc("duplicate_quote", { p_quote: from.id, p_client: clientId!, ...(a.property_id && { p_property: a.property_id }), p_title: a.title ?? from.title });
        if (error) throw new Error(friendly(error.message));
        id = data;
        // Which app's project it is, which the database's copy leaves behind (services/quoteOptions.ts
        // duplicateQuote). What was measured stays with the place it was measured at.
        if (from.work_kind) patch.work_kind = from.work_kind;
      } else {
        id = (await duplicateQuote(ctx.db, ctx.companyId, from.id)).id;
        if (a.title) patch.title = a.title;
      }
      const { error: unsaved } = Object.keys(patch).length ? await ctx.db.from("quotes").update(patch).eq("id", id).eq("company_id", ctx.companyId) : { error: null };
      const { id: _, recurrence_rule, active_months, starts_on, ends_on, ...made } = await one(
        ctx.db
          .from("quotes")
          .select("id, number, title, subtotal, discount_amount, tax_amount, total, valid_until, recurrence_rule, active_months, starts_on, ends_on, client:clients(id, display_name), property:properties(id, line1)")
          .eq("id", id)
          .maybeSingle(),
        "The copy",
      );
      const today = localDate(new Date(), ctx.timezone);
      const check = [
        unsaved && `The copy was made, but its ${Object.keys(patch).map((k) => ({ title: "title", work_kind: "kind of work", tax_rate: "sales tax" })[k]).join(" and ")} couldn't be set: ${friendly(unsaved.message)}`,
        !made.valid_until && "It has no valid-until day: the old one has passed.",
        recurrence_rule && ((starts_on && starts_on < today) || (ends_on && ends_on < today)) && "Its first or last day has passed: set new ones.",
        another && from.message && "Its message came along: check that it doesn't name the other client.",
        another && !made.property && "It has no property yet.",
        from.promo_code_id && "The promo code didn't come along, only the discount it gave.",
        from.change_order_for && "The first one is a change order for a job. This copy isn't: approving it makes a job of its own.",
      ].filter(Boolean);
      return { quote_id: id, ...made, ...repeatsAs({ recurrence_rule, active_months, starts_on, ends_on }), ...(check.length && { to_check: check }) };
    },
  }),
} satisfies Record<string, AnyTool>;
