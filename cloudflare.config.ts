import { bindings, defineConfig, defineContainer, exports, triggers } from "cf/config";

const aggregatorContainer = defineContainer({
  name: "aggregator-container",
  image: { dockerfile: "./Dockerfile" },
  instanceType: "basic",
  maxInstances: 1,
});

export default defineConfig({
  worker: {
    name: "trend-catcher",
    compatibilityDate: "2025-11-17",
    compatibilityFlags: ["nodejs_compat"],
    entrypoint: "src/index.tsx",
    observability: {
      enabled: true,
      headSamplingRate: 1,
    },
    triggers: [
      triggers.scheduled({
        schedule: "0 0 * * *",
      }),
      triggers.queue({
        name: "scrape-queue",
        maxBatchSize: 10,
        maxBatchTimeout: 5,
        maxRetries: 3,
      }),
    ],
    env: {
      MEDIA_BASE_URL: bindings.text(""),
      MEDIA_RETENTION_DAYS: bindings.text("14"),
      DB: bindings.d1({
        name: "trend-catcher-db",
        id: "7a46a8d3-0b26-4d48-bbd2-f7f3d87de58b",
      }),
      MEDIA: bindings.r2({
        name: "trend-catcher-media",
      }),
      EMAIL: bindings.sendEmail({
        dev: {
          remote: true,
        },
      }),
      SCRAPE_QUEUE: bindings.queue({
        name: "scrape-queue",
      }),
      AGGREGATOR_CONTAINER: bindings.durableObject({
        worker: "trend-catcher",
        exportName: "AggregatorContainer",
      }),
      DEEPSEEK_API_KEY: bindings.secret(),
      INTERNAL_SECRET: bindings.secret(),
    },
    exports: {
      AggregatorContainer: exports.durableObject({
        storage: "sqlite",
        container: aggregatorContainer,
      }),
    },
  },
  containers: [aggregatorContainer],
});
