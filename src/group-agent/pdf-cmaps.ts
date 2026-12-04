// pdf.js's predefined CMaps, bundled as Data modules (group-agent/wrangler.jsonc rules) so Chinese PDFs that use
// UniGB-UCS2-H and the like extract text in the Worker, as the bot's parser does (src/document-worker.mjs).
// One import per file in node_modules/pdfjs-dist/cmaps; test/group-agent-documents.ts fails when the list drifts.
// Imported only by pdf-runtime.ts, and only with a dynamic import, so Node tests never load .bcmap files.
import c0 from "pdfjs-dist/cmaps/78-EUC-H.bcmap";
import c1 from "pdfjs-dist/cmaps/78-EUC-V.bcmap";
import c2 from "pdfjs-dist/cmaps/78-H.bcmap";
import c3 from "pdfjs-dist/cmaps/78-RKSJ-H.bcmap";
import c4 from "pdfjs-dist/cmaps/78-RKSJ-V.bcmap";
import c5 from "pdfjs-dist/cmaps/78-V.bcmap";
import c6 from "pdfjs-dist/cmaps/78ms-RKSJ-H.bcmap";
import c7 from "pdfjs-dist/cmaps/78ms-RKSJ-V.bcmap";
import c8 from "pdfjs-dist/cmaps/83pv-RKSJ-H.bcmap";
import c9 from "pdfjs-dist/cmaps/90ms-RKSJ-H.bcmap";
import c10 from "pdfjs-dist/cmaps/90ms-RKSJ-V.bcmap";
import c11 from "pdfjs-dist/cmaps/90msp-RKSJ-H.bcmap";
import c12 from "pdfjs-dist/cmaps/90msp-RKSJ-V.bcmap";
import c13 from "pdfjs-dist/cmaps/90pv-RKSJ-H.bcmap";
import c14 from "pdfjs-dist/cmaps/90pv-RKSJ-V.bcmap";
import c15 from "pdfjs-dist/cmaps/Add-H.bcmap";
import c16 from "pdfjs-dist/cmaps/Add-RKSJ-H.bcmap";
import c17 from "pdfjs-dist/cmaps/Add-RKSJ-V.bcmap";
import c18 from "pdfjs-dist/cmaps/Add-V.bcmap";
import c19 from "pdfjs-dist/cmaps/Adobe-CNS1-0.bcmap";
import c20 from "pdfjs-dist/cmaps/Adobe-CNS1-1.bcmap";
import c21 from "pdfjs-dist/cmaps/Adobe-CNS1-2.bcmap";
import c22 from "pdfjs-dist/cmaps/Adobe-CNS1-3.bcmap";
import c23 from "pdfjs-dist/cmaps/Adobe-CNS1-4.bcmap";
import c24 from "pdfjs-dist/cmaps/Adobe-CNS1-5.bcmap";
import c25 from "pdfjs-dist/cmaps/Adobe-CNS1-6.bcmap";
import c26 from "pdfjs-dist/cmaps/Adobe-CNS1-UCS2.bcmap";
import c27 from "pdfjs-dist/cmaps/Adobe-GB1-0.bcmap";
import c28 from "pdfjs-dist/cmaps/Adobe-GB1-1.bcmap";
import c29 from "pdfjs-dist/cmaps/Adobe-GB1-2.bcmap";
import c30 from "pdfjs-dist/cmaps/Adobe-GB1-3.bcmap";
import c31 from "pdfjs-dist/cmaps/Adobe-GB1-4.bcmap";
import c32 from "pdfjs-dist/cmaps/Adobe-GB1-5.bcmap";
import c33 from "pdfjs-dist/cmaps/Adobe-GB1-UCS2.bcmap";
import c34 from "pdfjs-dist/cmaps/Adobe-Japan1-0.bcmap";
import c35 from "pdfjs-dist/cmaps/Adobe-Japan1-1.bcmap";
import c36 from "pdfjs-dist/cmaps/Adobe-Japan1-2.bcmap";
import c37 from "pdfjs-dist/cmaps/Adobe-Japan1-3.bcmap";
import c38 from "pdfjs-dist/cmaps/Adobe-Japan1-4.bcmap";
import c39 from "pdfjs-dist/cmaps/Adobe-Japan1-5.bcmap";
import c40 from "pdfjs-dist/cmaps/Adobe-Japan1-6.bcmap";
import c41 from "pdfjs-dist/cmaps/Adobe-Japan1-UCS2.bcmap";
import c42 from "pdfjs-dist/cmaps/Adobe-Korea1-0.bcmap";
import c43 from "pdfjs-dist/cmaps/Adobe-Korea1-1.bcmap";
import c44 from "pdfjs-dist/cmaps/Adobe-Korea1-2.bcmap";
import c45 from "pdfjs-dist/cmaps/Adobe-Korea1-UCS2.bcmap";
import c46 from "pdfjs-dist/cmaps/B5-H.bcmap";
import c47 from "pdfjs-dist/cmaps/B5-V.bcmap";
import c48 from "pdfjs-dist/cmaps/B5pc-H.bcmap";
import c49 from "pdfjs-dist/cmaps/B5pc-V.bcmap";
import c50 from "pdfjs-dist/cmaps/CNS-EUC-H.bcmap";
import c51 from "pdfjs-dist/cmaps/CNS-EUC-V.bcmap";
import c52 from "pdfjs-dist/cmaps/CNS1-H.bcmap";
import c53 from "pdfjs-dist/cmaps/CNS1-V.bcmap";
import c54 from "pdfjs-dist/cmaps/CNS2-H.bcmap";
import c55 from "pdfjs-dist/cmaps/CNS2-V.bcmap";
import c56 from "pdfjs-dist/cmaps/ETHK-B5-H.bcmap";
import c57 from "pdfjs-dist/cmaps/ETHK-B5-V.bcmap";
import c58 from "pdfjs-dist/cmaps/ETen-B5-H.bcmap";
import c59 from "pdfjs-dist/cmaps/ETen-B5-V.bcmap";
import c60 from "pdfjs-dist/cmaps/ETenms-B5-H.bcmap";
import c61 from "pdfjs-dist/cmaps/ETenms-B5-V.bcmap";
import c62 from "pdfjs-dist/cmaps/EUC-H.bcmap";
import c63 from "pdfjs-dist/cmaps/EUC-V.bcmap";
import c64 from "pdfjs-dist/cmaps/Ext-H.bcmap";
import c65 from "pdfjs-dist/cmaps/Ext-RKSJ-H.bcmap";
import c66 from "pdfjs-dist/cmaps/Ext-RKSJ-V.bcmap";
import c67 from "pdfjs-dist/cmaps/Ext-V.bcmap";
import c68 from "pdfjs-dist/cmaps/GB-EUC-H.bcmap";
import c69 from "pdfjs-dist/cmaps/GB-EUC-V.bcmap";
import c70 from "pdfjs-dist/cmaps/GB-H.bcmap";
import c71 from "pdfjs-dist/cmaps/GB-V.bcmap";
import c72 from "pdfjs-dist/cmaps/GBK-EUC-H.bcmap";
import c73 from "pdfjs-dist/cmaps/GBK-EUC-V.bcmap";
import c74 from "pdfjs-dist/cmaps/GBK2K-H.bcmap";
import c75 from "pdfjs-dist/cmaps/GBK2K-V.bcmap";
import c76 from "pdfjs-dist/cmaps/GBKp-EUC-H.bcmap";
import c77 from "pdfjs-dist/cmaps/GBKp-EUC-V.bcmap";
import c78 from "pdfjs-dist/cmaps/GBT-EUC-H.bcmap";
import c79 from "pdfjs-dist/cmaps/GBT-EUC-V.bcmap";
import c80 from "pdfjs-dist/cmaps/GBT-H.bcmap";
import c81 from "pdfjs-dist/cmaps/GBT-V.bcmap";
import c82 from "pdfjs-dist/cmaps/GBTpc-EUC-H.bcmap";
import c83 from "pdfjs-dist/cmaps/GBTpc-EUC-V.bcmap";
import c84 from "pdfjs-dist/cmaps/GBpc-EUC-H.bcmap";
import c85 from "pdfjs-dist/cmaps/GBpc-EUC-V.bcmap";
import c86 from "pdfjs-dist/cmaps/H.bcmap";
import c87 from "pdfjs-dist/cmaps/HKdla-B5-H.bcmap";
import c88 from "pdfjs-dist/cmaps/HKdla-B5-V.bcmap";
import c89 from "pdfjs-dist/cmaps/HKdlb-B5-H.bcmap";
import c90 from "pdfjs-dist/cmaps/HKdlb-B5-V.bcmap";
import c91 from "pdfjs-dist/cmaps/HKgccs-B5-H.bcmap";
import c92 from "pdfjs-dist/cmaps/HKgccs-B5-V.bcmap";
import c93 from "pdfjs-dist/cmaps/HKm314-B5-H.bcmap";
import c94 from "pdfjs-dist/cmaps/HKm314-B5-V.bcmap";
import c95 from "pdfjs-dist/cmaps/HKm471-B5-H.bcmap";
import c96 from "pdfjs-dist/cmaps/HKm471-B5-V.bcmap";
import c97 from "pdfjs-dist/cmaps/HKscs-B5-H.bcmap";
import c98 from "pdfjs-dist/cmaps/HKscs-B5-V.bcmap";
import c99 from "pdfjs-dist/cmaps/Hankaku.bcmap";
import c100 from "pdfjs-dist/cmaps/Hiragana.bcmap";
import c101 from "pdfjs-dist/cmaps/KSC-EUC-H.bcmap";
import c102 from "pdfjs-dist/cmaps/KSC-EUC-V.bcmap";
import c103 from "pdfjs-dist/cmaps/KSC-H.bcmap";
import c104 from "pdfjs-dist/cmaps/KSC-Johab-H.bcmap";
import c105 from "pdfjs-dist/cmaps/KSC-Johab-V.bcmap";
import c106 from "pdfjs-dist/cmaps/KSC-V.bcmap";
import c107 from "pdfjs-dist/cmaps/KSCms-UHC-H.bcmap";
import c108 from "pdfjs-dist/cmaps/KSCms-UHC-HW-H.bcmap";
import c109 from "pdfjs-dist/cmaps/KSCms-UHC-HW-V.bcmap";
import c110 from "pdfjs-dist/cmaps/KSCms-UHC-V.bcmap";
import c111 from "pdfjs-dist/cmaps/KSCpc-EUC-H.bcmap";
import c112 from "pdfjs-dist/cmaps/KSCpc-EUC-V.bcmap";
import c113 from "pdfjs-dist/cmaps/Katakana.bcmap";
import c114 from "pdfjs-dist/cmaps/NWP-H.bcmap";
import c115 from "pdfjs-dist/cmaps/NWP-V.bcmap";
import c116 from "pdfjs-dist/cmaps/RKSJ-H.bcmap";
import c117 from "pdfjs-dist/cmaps/RKSJ-V.bcmap";
import c118 from "pdfjs-dist/cmaps/Roman.bcmap";
import c119 from "pdfjs-dist/cmaps/UniCNS-UCS2-H.bcmap";
import c120 from "pdfjs-dist/cmaps/UniCNS-UCS2-V.bcmap";
import c121 from "pdfjs-dist/cmaps/UniCNS-UTF16-H.bcmap";
import c122 from "pdfjs-dist/cmaps/UniCNS-UTF16-V.bcmap";
import c123 from "pdfjs-dist/cmaps/UniCNS-UTF32-H.bcmap";
import c124 from "pdfjs-dist/cmaps/UniCNS-UTF32-V.bcmap";
import c125 from "pdfjs-dist/cmaps/UniCNS-UTF8-H.bcmap";
import c126 from "pdfjs-dist/cmaps/UniCNS-UTF8-V.bcmap";
import c127 from "pdfjs-dist/cmaps/UniGB-UCS2-H.bcmap";
import c128 from "pdfjs-dist/cmaps/UniGB-UCS2-V.bcmap";
import c129 from "pdfjs-dist/cmaps/UniGB-UTF16-H.bcmap";
import c130 from "pdfjs-dist/cmaps/UniGB-UTF16-V.bcmap";
import c131 from "pdfjs-dist/cmaps/UniGB-UTF32-H.bcmap";
import c132 from "pdfjs-dist/cmaps/UniGB-UTF32-V.bcmap";
import c133 from "pdfjs-dist/cmaps/UniGB-UTF8-H.bcmap";
import c134 from "pdfjs-dist/cmaps/UniGB-UTF8-V.bcmap";
import c135 from "pdfjs-dist/cmaps/UniJIS-UCS2-H.bcmap";
import c136 from "pdfjs-dist/cmaps/UniJIS-UCS2-HW-H.bcmap";
import c137 from "pdfjs-dist/cmaps/UniJIS-UCS2-HW-V.bcmap";
import c138 from "pdfjs-dist/cmaps/UniJIS-UCS2-V.bcmap";
import c139 from "pdfjs-dist/cmaps/UniJIS-UTF16-H.bcmap";
import c140 from "pdfjs-dist/cmaps/UniJIS-UTF16-V.bcmap";
import c141 from "pdfjs-dist/cmaps/UniJIS-UTF32-H.bcmap";
import c142 from "pdfjs-dist/cmaps/UniJIS-UTF32-V.bcmap";
import c143 from "pdfjs-dist/cmaps/UniJIS-UTF8-H.bcmap";
import c144 from "pdfjs-dist/cmaps/UniJIS-UTF8-V.bcmap";
import c145 from "pdfjs-dist/cmaps/UniJIS2004-UTF16-H.bcmap";
import c146 from "pdfjs-dist/cmaps/UniJIS2004-UTF16-V.bcmap";
import c147 from "pdfjs-dist/cmaps/UniJIS2004-UTF32-H.bcmap";
import c148 from "pdfjs-dist/cmaps/UniJIS2004-UTF32-V.bcmap";
import c149 from "pdfjs-dist/cmaps/UniJIS2004-UTF8-H.bcmap";
import c150 from "pdfjs-dist/cmaps/UniJIS2004-UTF8-V.bcmap";
import c151 from "pdfjs-dist/cmaps/UniJISPro-UCS2-HW-V.bcmap";
import c152 from "pdfjs-dist/cmaps/UniJISPro-UCS2-V.bcmap";
import c153 from "pdfjs-dist/cmaps/UniJISPro-UTF8-V.bcmap";
import c154 from "pdfjs-dist/cmaps/UniJISX0213-UTF32-H.bcmap";
import c155 from "pdfjs-dist/cmaps/UniJISX0213-UTF32-V.bcmap";
import c156 from "pdfjs-dist/cmaps/UniJISX02132004-UTF32-H.bcmap";
import c157 from "pdfjs-dist/cmaps/UniJISX02132004-UTF32-V.bcmap";
import c158 from "pdfjs-dist/cmaps/UniKS-UCS2-H.bcmap";
import c159 from "pdfjs-dist/cmaps/UniKS-UCS2-V.bcmap";
import c160 from "pdfjs-dist/cmaps/UniKS-UTF16-H.bcmap";
import c161 from "pdfjs-dist/cmaps/UniKS-UTF16-V.bcmap";
import c162 from "pdfjs-dist/cmaps/UniKS-UTF32-H.bcmap";
import c163 from "pdfjs-dist/cmaps/UniKS-UTF32-V.bcmap";
import c164 from "pdfjs-dist/cmaps/UniKS-UTF8-H.bcmap";
import c165 from "pdfjs-dist/cmaps/UniKS-UTF8-V.bcmap";
import c166 from "pdfjs-dist/cmaps/V.bcmap";
import c167 from "pdfjs-dist/cmaps/WP-Symbol.bcmap";

export const CMAPS: Readonly<Record<string, ArrayBuffer>> = {
  "78-EUC-H.bcmap": c0,
  "78-EUC-V.bcmap": c1,
  "78-H.bcmap": c2,
  "78-RKSJ-H.bcmap": c3,
  "78-RKSJ-V.bcmap": c4,
  "78-V.bcmap": c5,
  "78ms-RKSJ-H.bcmap": c6,
  "78ms-RKSJ-V.bcmap": c7,
  "83pv-RKSJ-H.bcmap": c8,
  "90ms-RKSJ-H.bcmap": c9,
  "90ms-RKSJ-V.bcmap": c10,
  "90msp-RKSJ-H.bcmap": c11,
  "90msp-RKSJ-V.bcmap": c12,
  "90pv-RKSJ-H.bcmap": c13,
  "90pv-RKSJ-V.bcmap": c14,
  "Add-H.bcmap": c15,
  "Add-RKSJ-H.bcmap": c16,
  "Add-RKSJ-V.bcmap": c17,
  "Add-V.bcmap": c18,
  "Adobe-CNS1-0.bcmap": c19,
  "Adobe-CNS1-1.bcmap": c20,
  "Adobe-CNS1-2.bcmap": c21,
  "Adobe-CNS1-3.bcmap": c22,
  "Adobe-CNS1-4.bcmap": c23,
  "Adobe-CNS1-5.bcmap": c24,
  "Adobe-CNS1-6.bcmap": c25,
  "Adobe-CNS1-UCS2.bcmap": c26,
  "Adobe-GB1-0.bcmap": c27,
  "Adobe-GB1-1.bcmap": c28,
  "Adobe-GB1-2.bcmap": c29,
  "Adobe-GB1-3.bcmap": c30,
  "Adobe-GB1-4.bcmap": c31,
  "Adobe-GB1-5.bcmap": c32,
  "Adobe-GB1-UCS2.bcmap": c33,
  "Adobe-Japan1-0.bcmap": c34,
  "Adobe-Japan1-1.bcmap": c35,
  "Adobe-Japan1-2.bcmap": c36,
  "Adobe-Japan1-3.bcmap": c37,
  "Adobe-Japan1-4.bcmap": c38,
  "Adobe-Japan1-5.bcmap": c39,
  "Adobe-Japan1-6.bcmap": c40,
  "Adobe-Japan1-UCS2.bcmap": c41,
  "Adobe-Korea1-0.bcmap": c42,
  "Adobe-Korea1-1.bcmap": c43,
  "Adobe-Korea1-2.bcmap": c44,
  "Adobe-Korea1-UCS2.bcmap": c45,
  "B5-H.bcmap": c46,
  "B5-V.bcmap": c47,
  "B5pc-H.bcmap": c48,
  "B5pc-V.bcmap": c49,
  "CNS-EUC-H.bcmap": c50,
  "CNS-EUC-V.bcmap": c51,
  "CNS1-H.bcmap": c52,
  "CNS1-V.bcmap": c53,
  "CNS2-H.bcmap": c54,
  "CNS2-V.bcmap": c55,
  "ETHK-B5-H.bcmap": c56,
  "ETHK-B5-V.bcmap": c57,
  "ETen-B5-H.bcmap": c58,
  "ETen-B5-V.bcmap": c59,
  "ETenms-B5-H.bcmap": c60,
  "ETenms-B5-V.bcmap": c61,
  "EUC-H.bcmap": c62,
  "EUC-V.bcmap": c63,
  "Ext-H.bcmap": c64,
  "Ext-RKSJ-H.bcmap": c65,
  "Ext-RKSJ-V.bcmap": c66,
  "Ext-V.bcmap": c67,
  "GB-EUC-H.bcmap": c68,
  "GB-EUC-V.bcmap": c69,
  "GB-H.bcmap": c70,
  "GB-V.bcmap": c71,
  "GBK-EUC-H.bcmap": c72,
  "GBK-EUC-V.bcmap": c73,
  "GBK2K-H.bcmap": c74,
  "GBK2K-V.bcmap": c75,
  "GBKp-EUC-H.bcmap": c76,
  "GBKp-EUC-V.bcmap": c77,
  "GBT-EUC-H.bcmap": c78,
  "GBT-EUC-V.bcmap": c79,
  "GBT-H.bcmap": c80,
  "GBT-V.bcmap": c81,
  "GBTpc-EUC-H.bcmap": c82,
  "GBTpc-EUC-V.bcmap": c83,
  "GBpc-EUC-H.bcmap": c84,
  "GBpc-EUC-V.bcmap": c85,
  "H.bcmap": c86,
  "HKdla-B5-H.bcmap": c87,
  "HKdla-B5-V.bcmap": c88,
  "HKdlb-B5-H.bcmap": c89,
  "HKdlb-B5-V.bcmap": c90,
  "HKgccs-B5-H.bcmap": c91,
  "HKgccs-B5-V.bcmap": c92,
  "HKm314-B5-H.bcmap": c93,
  "HKm314-B5-V.bcmap": c94,
  "HKm471-B5-H.bcmap": c95,
  "HKm471-B5-V.bcmap": c96,
  "HKscs-B5-H.bcmap": c97,
  "HKscs-B5-V.bcmap": c98,
  "Hankaku.bcmap": c99,
  "Hiragana.bcmap": c100,
  "KSC-EUC-H.bcmap": c101,
  "KSC-EUC-V.bcmap": c102,
  "KSC-H.bcmap": c103,
  "KSC-Johab-H.bcmap": c104,
  "KSC-Johab-V.bcmap": c105,
  "KSC-V.bcmap": c106,
  "KSCms-UHC-H.bcmap": c107,
  "KSCms-UHC-HW-H.bcmap": c108,
  "KSCms-UHC-HW-V.bcmap": c109,
  "KSCms-UHC-V.bcmap": c110,
  "KSCpc-EUC-H.bcmap": c111,
  "KSCpc-EUC-V.bcmap": c112,
  "Katakana.bcmap": c113,
  "NWP-H.bcmap": c114,
  "NWP-V.bcmap": c115,
  "RKSJ-H.bcmap": c116,
  "RKSJ-V.bcmap": c117,
  "Roman.bcmap": c118,
  "UniCNS-UCS2-H.bcmap": c119,
  "UniCNS-UCS2-V.bcmap": c120,
  "UniCNS-UTF16-H.bcmap": c121,
  "UniCNS-UTF16-V.bcmap": c122,
  "UniCNS-UTF32-H.bcmap": c123,
  "UniCNS-UTF32-V.bcmap": c124,
  "UniCNS-UTF8-H.bcmap": c125,
  "UniCNS-UTF8-V.bcmap": c126,
  "UniGB-UCS2-H.bcmap": c127,
  "UniGB-UCS2-V.bcmap": c128,
  "UniGB-UTF16-H.bcmap": c129,
  "UniGB-UTF16-V.bcmap": c130,
  "UniGB-UTF32-H.bcmap": c131,
  "UniGB-UTF32-V.bcmap": c132,
  "UniGB-UTF8-H.bcmap": c133,
  "UniGB-UTF8-V.bcmap": c134,
  "UniJIS-UCS2-H.bcmap": c135,
  "UniJIS-UCS2-HW-H.bcmap": c136,
  "UniJIS-UCS2-HW-V.bcmap": c137,
  "UniJIS-UCS2-V.bcmap": c138,
  "UniJIS-UTF16-H.bcmap": c139,
  "UniJIS-UTF16-V.bcmap": c140,
  "UniJIS-UTF32-H.bcmap": c141,
  "UniJIS-UTF32-V.bcmap": c142,
  "UniJIS-UTF8-H.bcmap": c143,
  "UniJIS-UTF8-V.bcmap": c144,
  "UniJIS2004-UTF16-H.bcmap": c145,
  "UniJIS2004-UTF16-V.bcmap": c146,
  "UniJIS2004-UTF32-H.bcmap": c147,
  "UniJIS2004-UTF32-V.bcmap": c148,
  "UniJIS2004-UTF8-H.bcmap": c149,
  "UniJIS2004-UTF8-V.bcmap": c150,
  "UniJISPro-UCS2-HW-V.bcmap": c151,
  "UniJISPro-UCS2-V.bcmap": c152,
  "UniJISPro-UTF8-V.bcmap": c153,
  "UniJISX0213-UTF32-H.bcmap": c154,
  "UniJISX0213-UTF32-V.bcmap": c155,
  "UniJISX02132004-UTF32-H.bcmap": c156,
  "UniJISX02132004-UTF32-V.bcmap": c157,
  "UniKS-UCS2-H.bcmap": c158,
  "UniKS-UCS2-V.bcmap": c159,
  "UniKS-UTF16-H.bcmap": c160,
  "UniKS-UTF16-V.bcmap": c161,
  "UniKS-UTF32-H.bcmap": c162,
  "UniKS-UTF32-V.bcmap": c163,
  "UniKS-UTF8-H.bcmap": c164,
  "UniKS-UTF8-V.bcmap": c165,
  "V.bcmap": c166,
  "WP-Symbol.bcmap": c167,
};
