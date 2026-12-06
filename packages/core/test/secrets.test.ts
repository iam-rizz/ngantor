import { describe, expect, it } from "vitest";
import { maskSecrets } from "../src/secrets";

describe("maskSecrets", () => {
  it.each([
    ["sk-ant-abc123DEF456ghi789", "key sk-ant-abc123DEF456ghi789 end"],
    ["ghp_abcdefghijklmnopqrstuvwxyz0123456789", "token ghp_abcdefghijklmnopqrstuvwxyz0123456789"],
    ["github_pat_11ABCDEFG0abcdefghij_klmnop", "x github_pat_11ABCDEFG0abcdefghij_klmnop"],
    ["xoxb-1234567890-abcdefghij", "slack xoxb-1234567890-abcdefghij"],
    ["AKIAIOSFODNN7EXAMPLE", "aws AKIAIOSFODNN7EXAMPLE"],
    ["foo", "API_KEY=foo run"],
    ["foo", "GITHUB_TOKEN=foo"],
    ["x y", 'DB_PASSWORD="x y" next'],
    ["foo", "MY_SECRET=foo"],
    ["abc", "curl -H 'Authorization: Bearer abc' url"],
    ["abc", 'curl -H "Authorization: token abc" url'],
  ])("masks %s", (secret, input) => {
    const out = maskSecrets(input);
    expect(out).not.toContain(secret);
    expect(out).toContain("***");
  });

  it.each([
    ["abcdef123", '{"Authorization": "Bearer abcdef123"}'],
    ["xyz", "{'authorization': 'Basic xyz'}"],
    ["abc123", "token=abc123"],
    ["hunter2", "password=hunter2"],
    ["zzz", "api_key=zzz"],
    ["Token=x", "Token=x"],
    ["abcdef", "AWS_SECRET_ACCESS_KEY = abcdef"],
    ["abc123", "https://api.x.com/v1?access_token=abc123&x=1"],
    ["foo", "mytool --password foo"],
    ["foo", "mytool --token foo --verbose"],
    ["abc", "curl -H 'X-Api-Key: abc' u"],
    ["s3cretpass", "git clone https://user:s3cretpass@github.com/x/y"],
  ])("also masks %s in %s", (secret, input) => {
    const out = maskSecrets(input);
    expect(out).not.toContain(secret);
    expect(out).toContain("***");
  });

  it("keeps structure around masked values", () => {
    expect(maskSecrets("https://api.x.com/v1?access_token=abc123&x=1")).toBe(
      "https://api.x.com/v1?access_token=***&x=1",
    );
    expect(maskSecrets("https://user:s3cretpass@github.com/x/y")).toBe(
      "https://***@github.com/x/y",
    );
    expect(maskSecrets("mytool --token foo --verbose")).toBe("mytool --token *** --verbose");
  });

  it("keeps surrounding text", () => {
    expect(maskSecrets("API_KEY=foo run")).toBe("API_KEY=*** run");
    expect(maskSecrets('DB_PASSWORD="x y" next')).toBe("DB_PASSWORD=*** next");
  });

  it("leaves plain text unchanged", () => {
    const s = "ls -la src/index.ts && echo hello sk-short monkey business, the key point";
    expect(maskSecrets(s)).toBe(s);
  });

  it.each([
    ["abc", "KEY=abc"],
    ["abc", "Key=abc"],
    ["1", "echo x key=1"],
    ["foo", "mytool --key foo"],
    ["hunter2", "password: hunter2"],
    ["xval", "secret: xval"],
    ["tokval", "token: tokval"],
    ["abc", "X-Api-Key: abc"],
    ["def", "Authorization: Bearer abc,def"],
    ["def", '{"Authorization": "Bearer abc,def"}'],
  ])("whole-name key and colon forms mask %s in %s", (secret, input) => {
    const out = maskSecrets(input);
    expect(out).not.toContain(secret);
    expect(out).toContain("***");
  });

  it.each([
    ["abc def", 'curl --token "abc def" url'],
    ["abc def", "curl --api-token 'abc def' url"],
    ["a b", 'run --key "a b"'],
    ["multi word secret", "x --secret 'multi word secret' y"],
    ["def", 'token=abc"def'],
    ["def", "token=abc'def"],
    ["def", 'TOKEN=abc"def" rest'],
  ])("masks quoted and quote-embedded values: %s in %s", (secret, input) => {
    const out = maskSecrets(input);
    expect(out).not.toContain(secret);
    expect(out).toContain("***");
  });

  it.each([
    ["abc", 'curl -H "X-Auth-Token: Bearer abc" https://x'],
    ["def", "curl -H 'X-Api-Key: abc def' x"],
    ["def", 'curl -H "X-Auth-Token: abc def'],
    ["def", 'token="abc def'],
    ["def", '--token "abc def'],
    ["def", "export API_KEY='abc def"],
    ["abc", '{"token": "abc", "user": "bob"}'],
    ["hunter2", `curl -d '{"password":"hunter2"}' u`],
  ])(
    "masks header schemes, unterminated quotes and quoted JSON keys: %s in %s",
    (secret, input) => {
      const out = maskSecrets(input);
      expect(out).not.toContain(secret);
      expect(out).toContain("***");
    },
  );

  it.each([
    ["s my secret", "password: it's my secret"],
    ["def ghi", "X-Api-Key: abc'def ghi"],
    ["def ghi", `curl -H "X-Api-Key: abc'def ghi" x`],
    ["ghi", '{"secret": "abc\\"def ghi"}'],
    ["def", "token='abc\\'def'"],
    ["ghi", 'curl -H "X-Api-Key: abc\\"def ghi" x'],
    ["abc", "X-Auth-Token=Bearer abc"],
    ["abc", "TOKEN=bearer abc"],
  ])("does not leak past inner or escaped quotes: %s in %s", (secret, input) => {
    const out = maskSecrets(input);
    expect(out).not.toContain(secret);
    expect(out).toContain("***");
  });

  it("an unterminated quote masks only to the end of its line", () => {
    expect(maskSecrets('token="abc def\nnext line')).toBe("token=***\nnext line");
  });

  it("keeps the header value inside its quotes", () => {
    expect(maskSecrets('curl -H "X-Auth-Token: Bearer abc" https://x')).toBe(
      'curl -H "X-Auth-Token: ***" https://x',
    );
    expect(maskSecrets('{"token": "abc", "user": "bob"}')).toContain('"user": "bob"');
  });

  it.each([
    ["--token"],
    ['--token "'],
    ["--key '"],
    ['token=a"'],
    ["a-token"],
    ["x-"],
    ["KEY="],
    ["Authorization: "],
    ['"token": "'],
    ["X-Auth-Token: Bearer "],
    ["token='"],
    ['"secret": "\\'],
    ["X-Api-Key: a'"],
    ["T=Bearer "],
    ["https://"],
    ["sk-"],
  ])("handles 20 KB adversarial input under 50 ms (%s)", (unit) => {
    const input = unit.repeat(Math.ceil(20_000 / unit.length));
    const t0 = performance.now();
    maskSecrets(input);
    expect(performance.now() - t0).toBeLessThan(50);
  });

  it("masks a value on the next line", () => {
    expect(maskSecrets("token:\n  hunter2\nuser: rizz")).toBe("token: ***\nuser: rizz");
    expect(maskSecrets("password=\nhunter2")).toBe("password=***");
  });

  it.each(["|", "|-", ">", ">-", "|+", ">+"])("masks a YAML block scalar (%s)", (ind) => {
    expect(maskSecrets(`api_key: ${ind}\n  abc\n  def\nname: x`)).toBe("api_key: ***\nname: x");
  });

  it("masks only the indented block, not the next key", () => {
    expect(maskSecrets("db:\n  password: |\n    s3cret\n  host: h")).toBe(
      "db:\n  password: ***\n  host: h",
    );
  });

  it("a blank line after the name masks the next non-empty line", () => {
    expect(maskSecrets("token:\n\n  x\nok")).toBe("token: ***\nok");
  });

  it("compact JSON keeps the rest of the object", () => {
    expect(maskSecrets('{"token":"abc","x":1}')).toBe('{"token": ***,"x":1}');
    expect(maskSecrets('{"a":1,"secret":"q\\"w","b":2}')).toBe('{"a":1,"secret": ***,"b":2}');
  });

  it("stays fast on many empty secret keys", () => {
    const input = "token:\n".repeat(5000);
    const t0 = performance.now();
    maskSecrets(input);
    expect(performance.now() - t0).toBeLessThan(50);
  });

  it("masks every deeper-indented line after an empty key", () => {
    expect(maskSecrets("api_key:\n  - a\n  - b\nname: x")).toBe("api_key: ***\nname: x");
    expect(maskSecrets("token:\n    a\n    b")).toBe("token: ***");
    expect(maskSecrets("secret:\n  user: u\n\n  pass: p\nnext: 1")).toBe("secret: ***\nnext: 1");
  });

  const PEM = [
    "-----BEGIN RSA PRIVATE KEY-----",
    "MIIEpAIBAAKCAQEAbody1+line/abc",
    "Zm9vYmFyYmF6body2",
    "QUJDREVGbody3==",
    "-----END RSA PRIVATE KEY-----",
  ];

  it("masks an indented PEM body after an empty key", () => {
    const out = maskSecrets(`Private key:\n${PEM.map((l) => `  ${l}`).join("\n")}\nname: x`);
    expect(out).toBe("Private key: ***\nname: x");
  });

  it("masks an unindented PEM body up to a blank line or a new key", () => {
    expect(maskSecrets(`Private key:\n${PEM.join("\n")}\n\nls -la`)).toBe(
      "Private key: ***\n\nls -la",
    );
    expect(maskSecrets(`Private key:\n${PEM.join("\n")}\nname: x`)).toBe(
      "Private key: ***\nname: x",
    );
    expect(maskSecrets(`Private key:\n${PEM.join("\n")}`)).not.toMatch(/body|END/);
  });

  it("an unquoted key keeps masking past , } ]", () => {
    expect(maskSecrets('PASSWORD="abc",xyz')).toBe("PASSWORD=***");
    expect(maskSecrets('TOKEN="abc"}xyz')).toBe("TOKEN=***");
    expect(maskSecrets("SECRET='abc']xyz")).toBe("SECRET=***");
  });

  it("a block indicator with no deeper line masks the next non-empty line", () => {
    expect(maskSecrets("token: |\nhunter2")).toBe("token: ***");
    expect(maskSecrets("token: >\n\nhunter2\n")).toBe("token: ***\n");
  });

  it("reads key indentation from the right line with bare CR endings", () => {
    expect(maskSecrets("x: 1\r  token:\r    s\r  b: 2")).toBe("x: 1\r  token: ***\r  b: 2");
  });

  it("stays fast on 200 KB of CR-separated empty keys", () => {
    const input = "token:\r".repeat(Math.ceil(200_000 / 7));
    const t0 = performance.now();
    maskSecrets(input);
    expect(performance.now() - t0).toBeLessThan(250);
  });
});
