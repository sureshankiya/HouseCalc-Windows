/**
 * Versioned code cycles. Every calculation sheet stamps the cycle in its
 * Design-basis block, and every data table belongs to one cycle's standards.
 *
 * Pairings: the 2025 CBC / CRC adopt the 2024 IBC / IRC; the 2022 CBC / CRC
 * adopt the 2021 IBC / IRC. Referenced-standard editions are recorded here and
 * must be confirmed against IBC Chapter 35 of the adopted edition.
 *
 * Model-code (IBC / IRC) and other-state cycles reuse the referenced standards
 * of the same I-code edition; the engine's equations are those standards', so
 * only the governing-code names printed on the sheets differ. State amendments
 * are not modelled.
 */

import { DATA_VERSION } from "../version";

export type CycleId = "2025" | "2022" | "IBC2024" | "IBC2021" | "GA2024" | "OR2022" | "WA2021" | "FL2023" | "NYC2022";

export interface CodeCycle {
  id: CycleId;
  label: string;
  /** Model I-code edition the cycle is based on; drives edition-dependent equations (TMS, IRC section numbers). */
  edition: "2024" | "2021";
  /** California amendments in force (CALGreen etc. cited in the notes). */
  california: boolean;
  building: string;
  residential: string;
  /** full code names as written in the S0 codes panel */
  buildingName: string;
  residentialName: string;
  /** code for work on existing construction */
  existingCode: string;
  asce7: "ASCE 7-22" | "ASCE 7-16";
  nds: "NDS-2024" | "NDS-2018";
  ndsSupplement: string;
  sdpws: string;
  aci318: string;
  aisc360: string;
  tms402: string;
  /** IBC Table 1604.3 deflection limits as adopted by the CBC. */
  deflectionTable: string;
  liveLoadTable: string;
  /** ASCE 7-16 flat-roof snow includes Is; ASCE 7-22 does not (risk-targeted pg). */
  snowIncludesIs: boolean;
}

export const CODE_CYCLES = {
  "2025": {
    id: "2025",
    label: "2025 CBC / CRC (2024 IBC / IRC)",
    edition: "2024",
    california: true,
    building: "2025 CBC / 2024 IBC",
    residential: "2025 CRC / 2024 IRC",
    buildingName: "California Building Code",
    residentialName: "California Residential Code",
    existingCode: "2025 CEBC (California Existing Building Code)",
    asce7: "ASCE 7-22",
    nds: "NDS-2024",
    ndsSupplement: "NDS Supplement 2024",
    sdpws: "SDPWS-2021",
    aci318: "ACI 318-19",
    aisc360: "AISC 360-22",
    tms402: "TMS 402/602-22",
    deflectionTable: "CBC 2025 Table 1604.3",
    liveLoadTable: "CBC 2025 Table 1607.1",
    snowIncludesIs: false,
  },
  "2022": {
    id: "2022",
    label: "2022 CBC / CRC (2021 IBC / IRC)",
    edition: "2021",
    california: true,
    building: "2022 CBC / 2021 IBC",
    residential: "2022 CRC / 2021 IRC",
    buildingName: "California Building Code",
    residentialName: "California Residential Code",
    existingCode: "2022 CEBC (California Existing Building Code)",
    asce7: "ASCE 7-16",
    nds: "NDS-2018",
    ndsSupplement: "NDS Supplement 2018",
    sdpws: "SDPWS-2021",
    aci318: "ACI 318-19",
    aisc360: "AISC 360-16",
    tms402: "TMS 402/602-16",
    deflectionTable: "CBC 2022 Table 1604.3",
    liveLoadTable: "CBC 2022 Table 1607.1",
    snowIncludesIs: true,
  },
} as Record<CycleId, CodeCycle>;

/** Same referenced standards as a base cycle; only the governing-code names change. */
const basedOn = (
  base: CodeCycle,
  c: Pick<
    CodeCycle,
    "id" | "label" | "building" | "residential" | "buildingName" | "residentialName" | "existingCode"
  > &
    Partial<Pick<CodeCycle, "asce7" | "snowIncludesIs">>,
): CodeCycle => {
  const short = c.building.split(" / ")[0];
  return {
    ...base,
    california: false,
    ...c,
    deflectionTable: `${short} Table 1604.3`,
    liveLoadTable: `${short} Table 1607.1`,
  };
};

CODE_CYCLES.IBC2024 = basedOn(CODE_CYCLES["2025"], {
  id: "IBC2024",
  label: "2024 IBC / IRC (model code)",
  building: "2024 IBC",
  residential: "2024 IRC",
  buildingName: "International Building Code",
  residentialName: "International Residential Code",
  existingCode: "2024 IEBC (International Existing Building Code)",
});
CODE_CYCLES.IBC2021 = basedOn(CODE_CYCLES["2022"], {
  id: "IBC2021",
  label: "2021 IBC / IRC (model code)",
  building: "2021 IBC",
  residential: "2021 IRC",
  buildingName: "International Building Code",
  residentialName: "International Residential Code",
  existingCode: "2021 IEBC (International Existing Building Code)",
});
// shortcut: Georgia DCA amendments are not modelled (only the code name changes); check them by hand.
CODE_CYCLES.GA2024 = basedOn(CODE_CYCLES["2025"], {
  id: "GA2024",
  label: "2024 IBC w/ GA Amendments",
  building: "2024 IBC with Georgia Amendments",
  residential: "2024 IRC with Georgia Amendments",
  buildingName: "International Building Code with Georgia State Amendments",
  residentialName: "International Residential Code with Georgia State Amendments",
  existingCode: "2024 IEBC with Georgia State Amendments",
});
// shortcut: state editions as known at release; confirm the edition in force on the permit date before issue.
CODE_CYCLES.OR2022 = basedOn(CODE_CYCLES["2022"], {
  id: "OR2022",
  label: "Oregon 2022 OSSC / 2023 ORSC (2021 IBC / IRC)",
  building: "2022 OSSC / 2021 IBC",
  residential: "2023 ORSC / 2021 IRC",
  buildingName: "Oregon Structural Specialty Code",
  residentialName: "Oregon Residential Specialty Code",
  existingCode: "2022 OSSC provisions for existing buildings, as adopted by the State of Oregon",
});
CODE_CYCLES.WA2021 = basedOn(CODE_CYCLES["2022"], {
  id: "WA2021",
  label: "Washington 2021 IBC / IRC (WAC 51-50 / 51-51)",
  building: "2021 IBC (WAC 51-50)",
  residential: "2021 IRC (WAC 51-51)",
  buildingName: "International Building Code with Washington State amendments",
  residentialName: "International Residential Code with Washington State amendments",
  existingCode: "2021 IEBC (WAC 51-50)",
});

// FBC 8th Ed. (2023): 2021 I-code base (NDS-2018, AISC 360-16, TMS 402-16) but loads to ASCE 7-22.
// shortcut: HVHZ (Miami-Dade / Broward) provisions of FBC 1620 / 2314-2330 are not modelled, check them by hand there.
CODE_CYCLES.FL2023 = basedOn(CODE_CYCLES["2022"], {
  id: "FL2023",
  label: "Florida 2023 FBC / FBC-R 8th Ed. (2021 IBC / IRC, ASCE 7-22)",
  building: "2023 FBC / 2021 IBC",
  residential: "2023 FBC-R / 2021 IRC",
  buildingName: "Florida Building Code, Building, 8th Edition",
  residentialName: "Florida Building Code, Residential, 8th Edition",
  existingCode: "2023 FBC-EB (Florida Building Code, Existing Building, 8th Edition)",
  asce7: "ASCE 7-22",
  snowIncludesIs: false,
});

// NYC 2022 BC (2015 IBC base) Ch. 35 lists ASCE 7-16, AISC 360-16, NDS-2018 and TMS 402-16, the same as this base.
// shortcut: Ch. 35 also lists ACI 318-14 and SDPWS-2015; the engine calculates to ACI 318-19 / SDPWS-2021 and prints
// those, and NYC BC 1609 / 1613 changes to ASCE 7-16 wind and seismic are not modelled, check them by hand.
// NYC adopts no IRC: the IRC is cited only for the prescriptive sections the notes reference.
CODE_CYCLES.NYC2022 = basedOn(CODE_CYCLES["2022"], {
  id: "NYC2022",
  label: "2022 NYC Building Code (2015 IBC base)",
  building: "2022 NYC BC",
  residential: "2021 IRC (reference only)",
  buildingName: "New York City Building Code",
  residentialName: "International Residential Code, not adopted in NYC; cited for prescriptive provisions only",
  existingCode: "2022 NYC Existing Building Code",
});

export const CYCLE_IDS = Object.keys(CODE_CYCLES) as [CycleId, ...CycleId[]];
export const CYCLE_LIST = CYCLE_IDS.map((id) => CODE_CYCLES[id]);

/** Short ids written by older / patched builds ("2024" = 2024 IBC / IRC, "2021" = 2021 IBC / IRC). */
export const CYCLE_ALIASES: Record<string, CycleId> = { "2024": "IBC2024", "2021": "IBC2021" };

export const getCycle = (id?: string): CodeCycle =>
  CODE_CYCLES[(CYCLE_ALIASES[id ?? ""] ?? id ?? "2025") as CycleId] ?? CODE_CYCLES["2025"];

/** Engine and data-library versions printed on every sheet (src/engine/version.ts). */
export { ENGINE_VERSION } from "../version";
export const dataLibraryVersion = (id: CycleId) => `${id}-cycle v${DATA_VERSION}`;
