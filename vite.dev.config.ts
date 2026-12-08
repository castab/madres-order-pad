import { realpath } from 'node:fs/promises';
import { mergeConfig, type Plugin } from 'vite';
import base from './vite.config.ts';

/**
 * UI development with no database and no printer: the real `createApp`
 * service runs in memory beside the Vite dev server, which proxies `/api` to
 * it. Prints use the service's PDF mode: each receipt is rendered for real and
 * saved in `.receipt-pdfs/`. Order data is lost when the server stops.
 */
const backendPort = 4177;
const backendOrigin = new URL(`http://127.0.0.1:${backendPort}`);

function memoryBackend(): Plugin {
  return {
    name: 'madres-memory-backend',
    async configureServer(vite) {
      const load = (path: string) => vite.ssrLoadModule(path);
      const [
        { createApp },
        { Orders },
        { PdfOutput },
        { Printing },
        { MemoryStationRepository, MemoryPrintJournal },
        { MemoryOrderRepository, testCaptureFrom },
        { testAuth },
      ] = await Promise.all([
        load('/printer-service/http.ts'),
        load('/printer-service/orders.ts'),
        load('/printer-service/output.ts'),
        load('/printer-service/printing.ts'),
        load('/tests/helpers/station.ts'),
        load('/tests/helpers/order-repository.ts'),
        load('/tests/helpers/auth.ts'),
      ]);

      const repository = new MemoryOrderRepository();
      const station = new MemoryStationRepository(repository);
      const journal = new MemoryPrintJournal();
      // The service's own PDF mode: real receipts, saved as files.
      const font = 'tests/fixtures/receipt-font.ttf';
      const pdfOutput = new PdfOutput('.receipt-pdfs', font);
      await pdfOutput.check();
      const output: typeof pdfOutput = Object.create(pdfOutput, {
        submit: {
          value: async (...args: Parameters<typeof pdfOutput.submit>) => {
            const file = await pdfOutput.submit(...args);
            vite.config.logger.info(
              `[memory backend] receipt saved to ${pdfOutput.directory}\\${file}`,
            );
            return file;
          },
        },
      });

      const server = createApp({
        auth: testAuth(),
        origin: backendOrigin,
        port: backendPort,
        root: await realpath('build'),
        station,
        menu: station.menu,
        orders: new Orders(repository, testCaptureFrom),
        cups: output,
        printing: new Printing(output, journal, font),
        pdfOutput,
      });
      // Vite restarts itself when this config changes; free the port first.
      const held = globalThis as { __madresBackend?: typeof server };
      held.__madresBackend?.closeAllConnections();
      await new Promise((resolve) =>
        held.__madresBackend ? held.__madresBackend.close(resolve) : resolve(0),
      );
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(backendPort, '127.0.0.1', resolve);
      });
      held.__madresBackend = server;

      // The backend keeps the modules it started with, so a change to shared
      // ticket or service code restarts it (and empties its memory) rather
      // than leaving it validating with old rules.
      const shared =
        /[\\/](src[\\/]lib[\\/](tickets|orders|printing)|printer-service|tests[\\/]helpers)[\\/]/;
      let restart: ReturnType<typeof setTimeout> | undefined;
      vite.watcher.on('change', (file) => {
        if (!shared.test(file) || /\.test\.ts$/.test(file)) return;
        clearTimeout(restart);
        restart = setTimeout(() => {
          vite.config.logger.info(
            '[memory backend] shared code changed; restarting with empty data',
          );
          void vite.restart();
        }, 300);
      });
    },
  };
}

export default mergeConfig(base, {
  plugins: [memoryBackend()],
  server: {
    proxy: {
      '/api': {
        target: backendOrigin.origin,
        changeOrigin: true,
        // The service only accepts its configured origin.
        headers: { Origin: backendOrigin.origin },
      },
    },
  },
});
