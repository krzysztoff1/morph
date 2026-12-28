// A Postgres URL carries a password: nothing that is shown or saved may hold it.
import { expect, test } from "bun:test";
import { safeUrl, withoutUrl } from "../src/sources";

test("a database URL is shown without its user and password, also inside a driver's error", () => {
  const url = "postgres://ann:s3cret%21@db.example:5433/shop";
  expect(safeUrl(url)).toBe("db.example:5433/shop");
  const said = withoutUrl(`Unable to connect to "${url}": password s3cret! was refused (s3cret%21)`, url);
  expect(said).toBe('Unable to connect to "db.example:5433/shop": password *** was refused (***)');
  expect(safeUrl("postgres://")).not.toContain("@");
});
