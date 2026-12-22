/**
 * The departments on the Digital Tree. `tier` is the height of the branch: 1 is the factory floor at the bottom,
 * 3 the top of the tree. DTU is there for its own tools; a project built for another department belongs to that one.
 * `aliases` are spellings typed before departments became a fixed list; only add one here
 * when it can mean a single department ("Production" alone could be either, so it is left for someone to place).
 */
export const departmentList = [
  { code: "PROD1", name: "Roll Making", subtitle: "Production 1", tier: 1, aliases: ["production 1", "prod 1", "prod1", "p1", "production 1 roll making"] },
  { code: "PROD2", name: "Conversion", subtitle: "Production 2", tier: 1, aliases: ["production 2", "prod 2", "prod2", "p2", "production 2 conversion"] },
  { code: "MTN", name: "Maintenance", subtitle: "", tier: 1, aliases: ["mtn", "maint", "mt"] },
  { code: "SHE", name: "SHE", subtitle: "Safety, Health & Environment", tier: 1, aliases: ["safety", "safety env", "safety environment", "safety health", "safety health environment", "hse", "ehs", "osh"] },
  { code: "DTU", name: "Digital Transformation Unit", subtitle: "", tier: 1, aliases: ["dtu", "digital transformation"] },
  { code: "RND", name: "R&D", subtitle: "", tier: 2, aliases: ["r d", "rnd", "rd", "research development"] },
  { code: "QM", name: "Quality Management", subtitle: "", tier: 2, aliases: ["qm", "quality", "qa", "qc", "qa qc", "qaqc", "quality control", "quality assurance"] },
  { code: "MMD", name: "MMD", subtitle: "Materials Management", tier: 2, aliases: ["mm", "material management", "materials management", "purchasing"] },
  { code: "LOG", name: "Logistics", subtitle: "", tier: 2, aliases: ["log", "logistic", "fg log", "warehouse"] },
  { code: "HR", name: "Human Resource", subtitle: "", tier: 3, aliases: ["hr", "hra", "human resources", "human resource admin", "hr admin"] },
  { code: "ACC", name: "Account", subtitle: "", tier: 3, aliases: ["acc", "accounts", "accounting", "finance", "account finance"] },
  { code: "BD", name: "Business Development", subtitle: "", tier: 3, aliases: ["bd", "biz dev"] }
] as const;

const normal = (value: string) => value.toLowerCase().replace(/&|\/|-|\band\b/g, " ").replace(/[^a-z0-9 ]/g, "").replace(/\b(department|dept)\b/g, "").replace(/\s+/g, " ").trim();

/** The code of the department a typed name clearly means, or null when it could be several or none. */
export function departmentCodeFor(typed: string) {
  const wanted = normal(typed);
  if (!wanted) return null;
  return departmentList.find(item => [item.name, item.code, ...item.aliases].some(name => normal(name) === wanted))?.code ?? null;
}
