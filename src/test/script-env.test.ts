import { describe, expect, it } from "vitest";
import {
  applyEnvValues,
  namedArgs,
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

describe("namedArgs", () => {
  const FLAGS = ["name", "password", "csv"] as const;

  it("reads a flag and its following value", () => {
    expect(namedArgs(["--name", "Mike Party"], FLAGS)).toEqual({ name: "Mike Party" });
  });

  it("reads the --flag=value form", () => {
    expect(namedArgs(["--name=Mike Party"], FLAGS)).toEqual({ name: "Mike Party" });
  });

  it("keeps equals signs inside a --flag=value value", () => {
    expect(namedArgs(["--password=a=b=c"], FLAGS)).toEqual({ password: "a=b=c" });
  });

  it("omits flags that were not passed", () => {
    expect(namedArgs(["--name", "X"], FLAGS)).toEqual({ name: "X" });
  });

  // --prod is the global switch every script in this directory shares. It
  // takes no value, so it must not swallow the token after it -- otherwise
  // `--prod --name X` would read "X" as nothing and drop the name.
  it("ignores --prod without consuming the next token", () => {
    expect(namedArgs(["--prod", "--name", "X"], FLAGS)).toEqual({ name: "X" });
    expect(namedArgs(["--name", "X", "--prod"], FLAGS)).toEqual({ name: "X" });
  });

  it("ignores a declared switch without consuming the next token", () => {
    expect(namedArgs(["--confirm", "--name", "X"], FLAGS, ["confirm"])).toEqual({ name: "X" });
  });

  it("still rejects a switch that was not declared", () => {
    expect(() => namedArgs(["--confirm", "--name", "X"], FLAGS)).toThrow(/--confirm/);
  });

  it("accepts a value that begins with a single dash", () => {
    expect(namedArgs(["--csv", "-odd-name.csv"], FLAGS)).toEqual({ csv: "-odd-name.csv" });
  });

  it("rejects an unknown flag rather than ignoring it", () => {
    expect(() => namedArgs(["--csvv", "list.csv"], FLAGS)).toThrow(/--csvv/);
  });

  it("rejects a flag with no value", () => {
    expect(() => namedArgs(["--name"], FLAGS)).toThrow(/--name/);
    expect(() => namedArgs(["--name", "--csv", "list.csv"], FLAGS)).toThrow(/--name/);
    expect(() => namedArgs(["--name="], FLAGS)).toThrow(/--name/);
  });

  it("rejects the same flag twice", () => {
    expect(() => namedArgs(["--csv", "a.csv", "--csv", "b.csv"], FLAGS)).toThrow(/--csv/);
  });

  // A bare word almost always means a quoting mistake, e.g.
  // `--name Mike Party` without the quotes, which would otherwise create a
  // campaign called "Mike".
  it("rejects a stray positional argument", () => {
    expect(() => namedArgs(["--name", "Mike", "Party"], FLAGS)).toThrow(/Party/);
  });
});
