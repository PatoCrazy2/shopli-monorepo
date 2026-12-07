import { db } from "../src";
import bcrypt from "bcryptjs";
import readline from "readline";

async function ask(query: string, hide = false): Promise<string> {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  return new Promise((resolve) => {
    if (hide) {
      process.stdout.write(query);
      const stdin = process.stdin;
      const wasRaw = stdin.isRaw;
      stdin.setRawMode?.(true);
      stdin.resume();

      let input = "";
      const onData = (char: Buffer) => {
        const c = char.toString();
        if (c === "\n" || c === "\r" || c === "\u0004") {
          stdin.removeListener("data", onData);
          stdin.setRawMode?.(wasRaw);
          rl.close();
          process.stdout.write("\n");
          resolve(input);
        } else if (c === "\u0003") {
          process.exit(1);
        } else if (c === "\b" || c === "\x7f") {
          input = input.slice(0, -1);
        } else {
          input += c;
        }
      };
      stdin.on("data", onData);
    } else {
      rl.question(query, (ans) => {
        rl.close();
        resolve(ans.trim());
      });
    }
  });
}

async function main() {
  console.log("\n=========================================");
  console.log(" 🔐 RESET PASSWORD DUEÑO (PRODUCCIÓN)");
  console.log("=========================================\n");

  const email = await ask("Email del Dueño: ");
  if (!email) {
    console.error("❌ El email es requerido.");
    process.exit(1);
  }

  // 1. Buscar y verificar rol DUEÑO
  const user = await db.user.findUnique({
    where: { email: email.toLowerCase().trim() },
    select: {
      id: true,
      email: true,
      role: true,
      name: true,
      empresa: {
        select: {
          id: true,
          nombre: true,
        },
      },
    },
  });

  if (!user) {
    console.error(`❌ Usuario con email "${email}" no encontrado.`);
    process.exit(1);
  }

  if (user.role !== "DUENO") {
    console.error(`❌ Operación denegada: el usuario tiene rol "${user.role}", no DUEÑO.`);
    process.exit(1);
  }

  console.log(`\nUsuario identificado: ${user.name || "Sin nombre"} (${user.email})`);
  console.log(`Empresa: ${user.empresa?.nombre ?? "Sin empresa asignada"}\n`);

  const password = await ask("Nueva contraseña: ", true);
  if (!password || password.length < 8) {
    console.error("❌ La contraseña debe tener al menos 8 caracteres.");
    process.exit(1);
  }

  const confirm = await ask("Confirmar nueva contraseña: ", true);
  if (password !== confirm) {
    console.error("❌ Las contraseñas no coinciden.");
    process.exit(1);
  }

  console.log("\n🔒 Hasheando con bcrypt (salt rounds: 10)...");
  const pin_hash = await bcrypt.hash(password, 10);

  // 2. Actualizar contraseña y limpiar bloqueos previos
  await db.user.update({
    where: { id: user.id },
    data: {
      pin_hash,
      failedLoginAttempts: 0,
      lockedUntil: null,
      updatedAt: new Date(),
    },
  });

  console.log(`✅ Contraseña actualizada exitosamente para ${user.email}.\n`);
}

main()
  .catch((e) => {
    console.error("❌ Error inesperado:", e);
    process.exit(1);
  })
  .finally(async () => {
    await db.$disconnect();
  });
