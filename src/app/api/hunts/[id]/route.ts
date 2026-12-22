import { NextResponse } from "next/server";
import { getReadyDb } from "@/db/client";
import type { AppDb } from "@/db/types";
import { deleteHunt } from "@/features/hunts/delete";
import { errorResponse, UUID } from "@/features/hunts/http";
import { requireAppAccess } from "@/lib/app-access";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Deletes a search for good (see `deleteHunt` for what stays). */
export async function DELETE(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const denied = requireAppAccess(req);
  if (denied) return denied;
  const { id } = await ctx.params;
  if (!UUID.test(id)) return NextResponse.json({ error: "id invalido" }, { status: 400 });
  try {
    return NextResponse.json(await deleteHunt((await getReadyDb()) as unknown as AppDb, id));
  } catch (e) {
    return errorResponse(e);
  }
}
