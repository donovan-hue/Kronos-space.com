import { fileURLToPath } from "node:url";
import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import normalizeZodComments from "./config/normalizeZodComments.js";
import { ensureApiSuffix } from "./src/services/apiUrl.js";

// Alias "@" → src (convención shadcn/ui).
const clientDir = fileURLToPath(new URL(".", import.meta.url));
const srcPath = fileURLToPath(new URL("./src", import.meta.url));

// The isolated design server opens the experiment, not the login screen.
// Normal dev/build/preview behavior remains unchanged.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, clientDir, "");
  const configuredApiUrl = ensureApiSuffix(
    process.env.VITE_API_URL ?? env.VITE_API_URL ?? ""
  );

  return {
  // Normaliza VITE_API_URL en tiempo de compilación: si el panel de
  // Cloudflare Pages o Vercel declara `https://api.kronos-space.com` sin el
  // sufijo `/api`, el bundle queda compilado directamente con
  // `https://api.kronos-space.com/api` y no incrusta la URL truncada.
  ...(configuredApiUrl ? {
    define: {
      "import.meta.env.VITE_API_URL": JSON.stringify(configuredApiUrl),
    },
  } : {}),
  // El MOTOR de Tailwind. Hasta el 2026-10-13 este proyecto escribía clases de
  // Tailwind (en el kit shadcn: diálogos, menús, recortador) pero NO tenía el
  // motor que las convierte en CSS: se importaba `tailwindcss/utilities.css` y
  // no se generaba ni una regla, así que geometrías enteras dependían de
  // parches escritos a mano. Con el plugin, las clases que el código ya declara
  // por fin producen CSS.
  //
  // El ORDEN importa: el motor va primero para que el CSS del kit se genere
  // antes y las capas kronos/priority conserven la cascada donde ya definían
  // algo. El preflight sigue desactivado (ver src/styles/tailwind.css).
  plugins: [tailwindcss(), react(), normalizeZodComments(), ...(mode === "design-preview" ? [{
    name: "design-preview-entry",
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        if (request.url?.split("?")[0] === "/") {
          response.writeHead(302, { Location: "/design-preview", "Cache-Control": "no-store" });
          response.end();
          return;
        }
        next();
      });
    }
  }] : []), ...(mode === "projects-demo" ? [{
    // Demo local de Proyectos: la raíz abre la demo, nunca la app sin backend.
    name: "projects-demo-entry",
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        if (request.url?.split("?")[0] === "/") {
          response.writeHead(302, { Location: "/demo.html#/projects", "Cache-Control": "no-store" });
          response.end();
          return;
        }
        next();
      });
    }
  }] : []), ...(mode === "nuevo-diseno" ? [{
    // Vista previa del «Nuevo diseño»: la raíz abre el laboratorio, no la app actual.
    name: "nuevo-diseno-entry",
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        if (request.url?.split("?")[0] === "/") {
          response.writeHead(302, { Location: "/design-preview/nuevo", "Cache-Control": "no-store" });
          response.end();
          return;
        }
        next();
      });
    }
  }] : [])],
  resolve: {
    alias: {
      "@": srcPath,
    },
  },
  // FASE 8 (frontend) — reparto de dependencias en trozos estables.
  //
  // Solo se agrupan las librerías que YA viajan en el arranque (React, el
  // router, la capa de consultas, el cliente HTTP y el socket): así un
  // cambio en el código de producto no invalida su caché.
  //
  // El resto se deja a Rollup a propósito. Un "vendor" cajón de sastre
  // arrastraba `three` y `zod` a la primera carga: bastaba con que un
  // módulo del arranque compartiera trozo con una dependencia del 3D para
  // que el navegador precargara 980 kB de motor gráfico en el login. Medido
  // y descartado; las dependencias exclusivas de rutas diferidas deben
  // quedarse en el trozo de su ruta.
  build: {
    manifest: true,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes("node_modules")) return undefined;
          if (/[\\/]node_modules[\\/](react-dom|react|scheduler)[\\/]/.test(id)) return "vendor-react";
          if (/[\\/]node_modules[\\/]react-router(-dom)?[\\/]/.test(id)) return "vendor-router";
          if (/[\\/]node_modules[\\/]@tanstack[\\/]/.test(id)) return "vendor-query";
          if (/[\\/]node_modules[\\/](socket\.io-client|engine\.io-client|engine\.io-parser|socket\.io-parser)[\\/]/.test(id)) return "vendor-socket";
          if (/[\\/]node_modules[\\/]axios[\\/]/.test(id)) return "vendor-http";
          // Núcleo y renderer son módulos ESM distintos de Three. Se mantienen
          // diferidos y cacheables, sin incluirlos en ningún vendor del login.
          if (/[\\/]node_modules[\\/]three[\\/]build[\\/]three\.core\.js$/.test(id)) return "three-core";
          if (/[\\/]node_modules[\\/]three[\\/]build[\\/]three\.module\.js$/.test(id)) return "three-renderer";
          return undefined;
        }
      }
    }
  },
  server: {
    host: "0.0.0.0",
    allowedHosts: true,
    port: 3000,
    proxy: {
      "/api": "http://localhost:5000",
      "/uploads": "http://localhost:5000",
      "/socket.io": {
        target: "http://localhost:5000",
        ws: true
      }
    }
  },
  // Mismo contrato para el artefacto de producción (`npm run preview`).
  // Sin este bloque, la vista previa escuchaba solo en localhost:4173 y
  // rechazaba los hosts del sandbox, así que no se podía comprobar el
  // build real —justo el que se despliega— antes de publicarlo.
  preview: {
    host: "0.0.0.0",
    allowedHosts: [".e2b.app"],
    port: 3000,
    proxy: {
      "/api": "http://localhost:5000",
      "/uploads": "http://localhost:5000",
      "/socket.io": {
        target: "http://localhost:5000",
        ws: true
      }
    }
  }
  };
});
