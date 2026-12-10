import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { SetupNeededNotice } from "@/components/setup-needed-notice";

describe("SetupNeededNotice", () => {
  it("shows the default English copy with no props", () => {
    render(<SetupNeededNotice />);

    expect(screen.getByText("Setup needed")).toBeInTheDocument();
    expect(screen.getByText("Connect the phone bank.")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Add the Supabase and Twilio settings described in the README, then reload this page.",
      ),
    ).toBeInTheDocument();
  });

  it("renders whatever dictionary slice it's given", () => {
    render(
      <SetupNeededNotice
        dictionary={{
          eyebrow: "Configuration requise",
          title: "Connectez le centre d'appels.",
          body: "Ajoutez les paramètres décrits dans le README, puis rechargez cette page.",
        }}
      />,
    );

    expect(screen.getByText("Configuration requise")).toBeInTheDocument();
  });
});
