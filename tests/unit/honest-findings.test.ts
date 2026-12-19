import { describe, expect, it } from "vitest";
import { buildFindings, siteFactsFrom, type SourceInput } from "@/features/diagnostic/findings";
import { extractPage, mergeExtractions } from "@/integrations/website-fetch/extract";

const read = (html: string, url: string): SourceInput => {
  const x = mergeExtractions([extractPage(html, url)]);
  return { sourceChannel: "website", sourceUrl: url, license: null, isMock: false, raw: { fetchedPages: 1, signals: x.signals, websiteText: x.websiteText } };
};
const company = (name: string, website: string) => ({ name, address: null, city: "Bogota", website });
const open = (c: ReturnType<typeof company>, s: SourceInput) => buildFindings(c, siteFactsFrom([s], [])).filter((f) => f.status === "opportunity").map((f) => f.id);

describe("never claims something false about a company's site", () => {
  it("a WhatsApp link with a badly written number is still a WhatsApp link", () => {
    const s = read('<title>Constructora Ossa López</title><a href="https://wa.me/+57350689797">Escríbanos</a>', "https://ossalopez.com/");
    expect(open(company("Constructora Ossa Lopez S.a.s.", "https://ossalopez.com"), s)).not.toContain("whatsapp");
  });
  it("a WhatsApp widget loaded by a script counts too", () => {
    const s = read('<title>Conco</title><script src="https://x.test/joinchat.js"></script>', "https://conco.com.co/");
    expect(open(company("Conco Constructores Sas", "https://conco.com.co"), s)).not.toContain("whatsapp");
  });
  it("still says it when the site really has none", () => {
    expect(open(company("Conco Constructores Sas", "https://conco.com.co"), read("<title>CONCO | Construcción</title>", "https://conco.com.co/"))).toContain("whatsapp");
  });
  it("sites read before this check make no WhatsApp claim until they are read again", () => {
    const s = read("<title>CONCO</title>", "https://conco.com.co/");
    delete (s.raw.signals as Record<string, unknown>).mentionsWhatsapp;
    expect(open(company("Conco Constructores Sas", "https://conco.com.co"), s)).not.toContain("whatsapp");
  });
  it("a domain now used by someone else counts as not reviewed", () => {
    const s = read("<title>FABET – Nhà Cái Casino Uy Tín</title><p>casino</p>", "https://12-volt.nl/");
    const f = buildFindings(company("Progaly Ingeniería & Construcciòn Sas", "https://progaly.com.co"), siteFactsFrom([s], []));
    expect(f.map((x) => [x.id, x.status])).toEqual([["site-unreviewed", "unknown"]]);
  });
});
