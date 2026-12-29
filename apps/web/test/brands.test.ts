import { expect, it } from "vitest";
import { brandOfAddress } from "@/components/ui/brands.tsx";

it("shows a company's logo only for that company's own address", () => {
  const seen = (address: string) => brandOfAddress(address);
  expect(seen("https://api.anthropic.com/v1")).toBe("anthropic");
  expect(seen("https://api.openai.com/v1")).toBe("openai");
  expect(seen("https://openrouter.ai/api/v1")).toBe("openrouter");
  expect(seen("http://localhost:11434/v1")).toBe("ollama");
  // Speaking a company's format, or having its name in the address, does not make a service that company's.
  expect(seen("https://openai.com.example.test/v1")).toBeNull();
  expect(seen("https://notopenai.com/v1")).toBeNull();
  expect(seen("https://llm.example.test/openai/v1")).toBeNull();
  expect(seen("not an address")).toBeNull();
});
