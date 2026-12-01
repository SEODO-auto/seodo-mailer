// File khởi động cho "Setup Node.js App" (cPanel / Passenger): nạp server dạng ES module
import('./src/server.js').catch((err) => {
  console.error(err);
  process.exit(1);
});
