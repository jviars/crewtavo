/**
 * The company's row and its settings, as every Settings page that changes them reads them: one
 * query under one key, always the same columns, so whichever page fetches first, the others read
 * the country, currency and address they need (Company, Quotes and invoices, Payments, Jobs and
 * costing, Workday and time clock, the invoice email).
 */
import { useQuery } from "@tanstack/react-query";
import { supabase, unwrap } from "@/lib/api";
import { loadSettings } from "@/lib/companySettings";
import { useSession } from "@/lib/session";

export function useCompanyDetails(enabled = true) {
  const { company } = useSession();
  return useQuery({
    queryKey: ["company", company.id],
    enabled,
    queryFn: async () => {
      const [row, settings] = await Promise.all([supabase().from("companies").select("name, slug, phone, email, website, address, timezone, currency, country, trade_preset").eq("id", company.id).single(), loadSettings(company.id)]);
      return { ...unwrap(row), settings };
    },
  });
}
