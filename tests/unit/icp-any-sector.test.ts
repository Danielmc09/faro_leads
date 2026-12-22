import { sectorNameKeywords } from "@/features/hunts/keywords";
import { describe, expect, it } from "vitest";
import { enrichCriteria, IcpCriteria, sectorOf } from "@/features/icp";

const icp = (o: Record<string, unknown>) => IcpCriteria.parse({ city: "Cali", country: "CO", ...o });

describe("any kind of customer", () => {
  it("a sector that only mentions builders keeps its own codes", () => {
    const c = enrichCriteria(icp({ sector: "Ferreterías proveedoras de materiales para constructoras", ciiu: ["4752", "4663"], nameKeywords: ["FERRETER"] }), "Ferreterías que le venden a constructoras en Cali");
    expect(c.ciiu).toEqual(["4752"]);
    expect(c.sellsProperty).toBeUndefined();
    expect(c.nameKeywords).toEqual(["FERRETER"]);
  });
  it("specialised sectors keep the codes the model proposed", () => {
    for (const [sector, ciiu] of [["Laboratorios dentales", "3250"], ["Software para restaurantes", "6201"], ["Construcción de vías", "4210"], ["Comida para mascotas", "1090"], ["Clínicas de gastroenterología", "8610"]])
      expect(enrichCriteria(icp({ sector, ciiu: [ciiu] }), sector).ciiu, sector).toEqual([ciiu]);
  });
  it("catalogue sectors are recognised by what they are", () => {
    expect(sectorOf("Clínicas dentales")?.sector).toBe("dental");
    expect(sectorOf("Empresas de construcción")?.sector).toBe("constructora");
    expect(sectorOf("Firmas de abogados")?.sector).toBe("abogados");
    expect(sectorOf("Transporte de carga")).toBeUndefined();
  });
  it("the words of the agent are enough to search names", () => {
    expect(sectorNameKeywords({ sector: "Transporte de carga", nameKeywords: ["TRANSPORT", "FLETES", "LOGISTIC"] })).toEqual(["TRANSPORT", "FLETES", "LOGISTIC"]);
  });
  it("builders are property sellers only when asked", () => {
    const base = { sector: "Constructoras", ciiu: ["4111"] };
    expect(enrichCriteria(icp(base), "Constructoras en Cali").sellsProperty).toBeUndefined();
    expect(enrichCriteria(icp(base), "Vendo un CRM a constructoras en Cali").sellsProperty).toBeUndefined();
    expect(enrichCriteria(icp(base), "Constructoras que venden apartamentos y locales comerciales").sellsProperty).toBe(true);
    expect(enrichCriteria(icp({ ...base, sellsProperty: false }), "constructoras que venden apartamentos").sellsProperty).toBeUndefined();
  });
});
