import { NextResponse } from "next/server";
import { requireAppAccess } from "@/lib/app-access";
import { getDb } from "@/db/client";
import { handleIcpAgent } from "@/features/icp/api";
import { dbCallRecorder, loadAiRates, recordAiCost } from "@/features/scoring/cost";
import { getAnthropic } from "@/integrations/anthropic";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const denied = requireAppAccess(req);
  if (denied) return denied;
  let json: unknown;
  try {
    json = await req.json();
  } catch {
    return NextResponse.json({ error: "JSON invalido" }, { status: 400 });
  }
  const { db } = getDb();
  const res = await handleIcpAgent(json, {
    ai: getAnthropic(),
    recorder: dbCallRecorder(db),
    recordCost: async (r) => {
      await recordAiCost(db, { usage: r.usage, rates: await loadAiRates(db), isMock: r.isMock, evidence: `icp_agent ${r.model}` });
    },
  });
  return NextResponse.json(res.body, { status: res.status });
}
