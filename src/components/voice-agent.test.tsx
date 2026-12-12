// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { VoiceAgent } from "./voice-agent";

const fetchMock = vi.fn();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === "/api/health") {
      return new Response(JSON.stringify({ ok: true, model: "hermes-3-llama-3.1-8b", provider: "openai-compatible" }), {
        status: 200,
      });
    }
    if (url.startsWith("/api/conversations")) {
      return new Response(
        JSON.stringify({
          id: "c1",
          title: "New conversation",
          createdAt: 1,
          updatedAt: 1,
          summary: "",
          facts: [],
          messages: [],
        }),
        { status: 201 },
      );
    }
    if (url.startsWith("/api/settings")) {
      return new Response(
        JSON.stringify({
          agentName: "Atlas",
          llm: { provider: "openai-compatible", baseUrl: "http://127.0.0.1:1234/v1", model: "", hasKey: false },
          embed: { provider: "openai-compatible", baseUrl: "http://127.0.0.1:1234/v1", model: "", hasKey: false },
          stt: { provider: "openai-compatible", baseUrl: "http://127.0.0.1:1234/v1", model: "", hasKey: false },
          tts: { provider: "kokoro", baseUrl: "", model: "", voice: "af_heart", hasKey: false },
        }),
        { status: 200 },
      );
    }
    return new Response("{}", { status: 404 });
  });

  Object.defineProperty(window, "speechSynthesis", {
    configurable: true,
    value: {
      getVoices: vi.fn(() => []),
      onvoiceschanged: null,
      cancel: vi.fn(),
      resume: vi.fn(),
      speak: vi.fn(),
    },
  });
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("VoiceAgent", () => {
  it("renders the headline and control buttons", async () => {
    render(<VoiceAgent />);
    expect(await screen.findByText(/Talk to Atlas\./)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Talk/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Settings/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /New chat/ })).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith("/api/health");
  });

  it("shows the resolved model in the status line", async () => {
    render(<VoiceAgent />);
    expect(await screen.findByText(/hermes-3-llama-3\.1-8b/)).toBeTruthy();
  });

  it("opens the settings modal from the header", async () => {
    render(<VoiceAgent />);
    await screen.findByText(/Talk to Atlas\./);
    const settingsButton = screen.getByRole("button", { name: /Settings/ });
    settingsButton.click();
    expect(await screen.findByText("Chat model")).toBeTruthy();
    expect(screen.getByLabelText(/Name/)).toBeTruthy();
  });

  it("persists preferences to localStorage", async () => {
    const user = userEvent.setup();
    render(<VoiceAgent />);
    await screen.findByText(/Talk to Atlas\./);
    await user.click(screen.getByRole("button", { name: /Hands-free/ }));
    expect(window.localStorage.getItem("voice-agent.handsFree")).toBe("0");
    await user.click(screen.getByRole("button", { name: /Sound on/ }));
    expect(window.localStorage.getItem("voice-agent.muted")).toBe("1");
  });
});
