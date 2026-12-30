import eslintPluginAstro from "eslint-plugin-astro";
import tseslint from "typescript-eslint";

const typescriptRules = Object.assign(
  {},
  ...tseslint.configs.recommended.map((config) => config.rules ?? {}),
);

/*
 * Module boundaries of src/server. The reasons are in docs/adr/0001-server-module-boundaries.md.
 * A later block replaces an earlier block's options for the same rule, so every file must match exactly one `boundary` block,
 * and that block lists all of its restrictions.
 */
const TESTS = "**/*.test.{ts,tsx}";
/** From a file in src/server to another part of it. */
const SERVER = "^(?:\\.\\.?/)+(?:(?:src/)?server/)?";
/** The same, but only out of the importing file's own folder: `../deletion`, not `./deletion`. */
const OUTSIDE = "^(?:\\./)*\\.\\./(?:\\.\\.?/)*(?:(?:src/)?server/)?";
/** From the client or shared code into src/server. */
const FROM_CLIENT = "^(?:(?:\\.\\.?/)+(?:src/)?|/src/)server/";
const EXT = "(?:\\.(?:j|t)s)?";

const modules = (...names) => names.map((name) => ({
  regex: `${OUTSIDE}${name}${EXT}(?:/.*)?$`,
  message: `This module must not use ${name}.`,
}));
const providerFiles = (from = SERVER) => ({
  regex: `${from}providers/(?!(?:index${EXT})?$)`,
  message: "Import providers/ through its index.",
});
const database = (from = SERVER) => ({
  regex: `${from}db/(?:db|schema)${EXT}$`,
  message: "Queries belong in a repository, credits/, limits/ or styles/. Only types may be imported here.",
  allowTypeImports: true,
});
const tables = (owner, ...importNames) => ({
  regex: `${SERVER}db/schema${EXT}$`,
  importNames,
  message: `Only ${owner} may use this table.`,
  allowTypeImports: true,
});
const creditTables = tables("credits/", "creditPeriods", "creditReservations");
const limitTable = tables("limits/", "falDailyUsage");

const syntax = (message, ...selectors) => selectors.map((selector) => ({ selector, message }));
const text = (pattern, message) => syntax(message, `Literal[value=/${pattern}/]`, `TemplateElement[value.raw=/${pattern}/]`);

/**
 * `no-restricted-imports` does not see `import("…")`, as a value or as a type. A selector cannot contain a slash in its pattern.
 */
const dynamicImports = ({ regex, message, allowTypeImports }) => {
  const pattern = `/${regex.replaceAll("/", "\\u002F")}/i`;
  return syntax(message, `ImportExpression[source.value=${pattern}]`, `ImportExpression[source.quasis.0.value.raw=${pattern}]`,
    ...(allowTypeImports ? [] : [`TSImportType[source.value=${pattern}]`]));
};

const queries = [
  ...syntax("Build queries with Drizzle, not with prepare().", "CallExpression[callee.property.name='prepare']", "CallExpression[callee.name='prepare']"),
  ...syntax("Do not use sql.raw.", "MemberExpression[property.name='raw']:matches([object.name='sql'], [object.property.name='sql'])"),
  ...syntax("Use sql only for a part of a query, not for a whole one.",
    "CallExpression[callee.property.name=/^(?:run|all|get|values)$/] > TaggedTemplateExpression.arguments:matches([tag.name='sql'], [tag.property.name='sql'])"),
  ...syntax("Keep the name sql, so that the query rules can see it.", "ImportSpecifier[imported.name='sql'][local.name!='sql']"),
];
const owned = {
  falApi: text("\\bfal\\.(?:run|media)\\b|\\.fal\\.ai\\b|falserverless", "Only providers/fal/ may name fal's hosts."),
  // providers/models.ts names pages of this site as the source of its prices.
  falSite: text("\\bfal\\.ai\\b", "Only providers/ may name fal's site."),
  creditTables: [
    ...text("credit_(?:periods|reservations)", "Only credits/ may use the credit tables."),
    ...syntax("Only credits/ may use the credit tables.", "MemberExpression[property.name=/^credit(?:Periods|Reservations)$/]"),
  ],
  limitTable: [
    ...text("fal_daily_usage", "Only limits/ may use the table of the daily limit."),
    ...syntax("Only limits/ may use the table of the daily limit.", "MemberExpression[property.name='falDailyUsage']"),
  ],
};

const importRules = (patterns, ...restrictions) => {
  const whole = patterns.filter((pattern) => !pattern.importNames);
  // A dynamic import does not say which names it uses, so where some tables are restricted it is refused for all of them.
  const byName = whole.length < patterns.length ? [{ ...creditTables, message: "Import tables by name, not with import()." }] : [];
  return {
    "@typescript-eslint/no-restricted-imports": ["error", { patterns }],
    "no-restricted-syntax": ["error", ...[...whole, ...byName].flatMap(dynamicImports), ...restrictions],
  };
};
/** `owns` names the entries of `owned` that these files may use. */
const boundary = (path, { except = [], imports, owns = [] }) => ({
  files: [`src/server/${path}`],
  ignores: [TESTS, ...except.map((name) => `src/server/${name}`)],
  plugins: { "@typescript-eslint": tseslint.plugin },
  rules: importRules(imports, ...queries, ...Object.keys(owned).filter((name) => !owns.includes(name)).flatMap((name) => owned[name])),
});
const FILES = "**/*.{js,ts,tsx}";
const withOwnBlock = ["providers", "limits", "credits", "image-processing", "story", "portrait", "styles", "db"];
const repositoryOf = (module, other) => {
  const imports = [...modules(other, "deletion"), providerFiles()];
  return [
    boundary(`${module}/${FILES}`, { except: [`${module}/repository.ts`], imports: [...imports, database()] }),
    boundary(`${module}/repository.ts`, { imports: [...imports, creditTables, limitTable] }),
  ];
};
const providerImports = modules("story", "portrait", "credits", "limits", "db", "deletion");

const serverBoundaries = [
  boundary(FILES, { except: withOwnBlock.map((folder) => `${folder}/**`), imports: [providerFiles(), database()] }),
  boundary(`providers/${FILES}`, { except: ["providers/fal/**"], imports: providerImports, owns: ["falSite"] }),
  boundary(`providers/fal/${FILES}`, { imports: providerImports, owns: ["falApi", "falSite"] }),
  boundary(`limits/${FILES}`, { imports: [...modules("story", "portrait", "credits", "providers", "deletion"), creditTables], owns: ["limitTable"] }),
  boundary(`credits/${FILES}`, { imports: [...modules("story", "portrait", "providers", "limits", "deletion"), limitTable], owns: ["creditTables"] }),
  boundary(`image-processing/${FILES}`, { imports: [...modules("story", "portrait", "credits", "limits", "providers"), database()] }),
  ...repositoryOf("story", "portrait"),
  ...repositoryOf("portrait", "story"),
  boundary(`styles/${FILES}`, { imports: [providerFiles(), creditTables, limitTable] }),
  boundary(`db/${FILES}`, { imports: [providerFiles()], owns: ["creditTables", "limitTable"] }),
  {
    files: ["src/**/*.{js,ts,tsx,astro}"],
    ignores: [TESTS, "src/server/**"],
    plugins: { "@typescript-eslint": tseslint.plugin },
    rules: importRules([providerFiles(FROM_CLIENT), database(FROM_CLIENT)]),
  },
];

export default [
  ...eslintPluginAstro.configs.recommended,
  {
    files: ["**/*.{astro,ts,tsx}"],
    plugins: {
      "@typescript-eslint": tseslint.plugin,
    },
    rules: typescriptRules,
  },
  {
    files: ["**/*.{ts,tsx,mts,cts}"],
    languageOptions: {
      parser: tseslint.parser,
    },
  },
  ...serverBoundaries,
];
