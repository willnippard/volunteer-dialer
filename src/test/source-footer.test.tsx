import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { SOURCE_CODE_URL, SourceFooter } from "@/components/source-footer";

describe("SourceFooter", () => {
  // AGPL section 13: everyone using the app over the network gets a way to
  // the corresponding source.
  it("links to the source code", () => {
    render(<SourceFooter label="Source code" />);

    expect(screen.getByRole("link", { name: "Source code" })).toHaveAttribute("href", SOURCE_CODE_URL);
  });
});
