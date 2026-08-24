import { describe, expect, it } from "vitest";
import {
  applyEnvValues,
  parseEnvFile,
  projectRefFromUrl,
  scriptArgs,
  selectEnvFile,
} from "../../scripts/lib/script-env";

describe("parseEnvFile", () => {
  it("reads plain KEY=VALUE lines", () => {
    expect(parseEnvFile("A=1\nB=two")).toEqual({ A: "1", B: "two" });
  });

  it("ignores blank lines and comments", () => {
    expect(parseEnvFile("# comment\n\nA=1\n")).toEqual({ A: "1" });
  });

  it("strips an export prefix and surrounding quotes", () => {
    expect(parseEnvFile('export A="quoted"\nB=\'single\'')).toEqual({ A: "quoted", B: "single" });
  });

  it("keeps equals signs inside a value", () => {
    expect(parseEnvFile("KEY=abc=def==")).toEqual({ KEY: "abc=def==" });
  });
});

describe("selectEnvFile", () => {
  it("defaults to the dev env file", () => {
    expect(selectEnvFile(["Some Name"])).toEqual({ envFile: ".env.local", isProd: false });
  });

  it("selects production only when --prod is passed", () => {
    expect(selectEnvFile(["Some Name", "--prod"])).toEqual({
      envFile: ".env.production",
      isProd: true,
    });
  });
});

describe("scriptArgs", () => {
  it("drops flags and preserves positional order", () => {
    expect(scriptArgs(["--prod", "Campaign Name", "Admin Name"])).toEqual([
      "Campaign Name",
      "Admin Name",
    ]);
    expect(scriptArgs(["Campaign Name", "--prod", "Admin Name"])).toEqual([
      "Campaign Name",
      "Admin Name",
    ]);
  });
});

describe("projectRefFromUrl", () => {
  it("extracts the Supabase project ref", () => {
    expect(projectRefFromUrl("https://abcdef.supabase.co")).toBe("abcdef");
  });
});

describe("applyEnvValues", () => {
  // The whole point of the guard: `node --env-file` leaves an inherited
  // variable alone, which is how a script aimed at dev ends up writing to
  // production. The file has to win.
  it("overrides a variable that is already set", () => {
    const env = { NEXT_PUBLIC_SUPABASE_URL: "https://production.supabase.co" };
    applyEnvValues({ NEXT_PUBLIC_SUPABASE_URL: "https://dev.supabase.co" }, env);
    expect(env.NEXT_PUBLIC_SUPABASE_URL).toBe("https://dev.supabase.co");
  });

  it("leaves unrelated variables in place", () => {
    const env: Record<string, string | undefined> = { PATH: "/usr/bin" };
    applyEnvValues({ A: "1" }, env);
    expect(env).toEqual({ PATH: "/usr/bin", A: "1" });
  });
});
