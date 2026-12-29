# Đóng gói 1 file .exe Windows x64 portable với Web UI local

Công cụ phải chạy được trên máy người khác mà không cần cài Bun/Node/Chrome và chỉ phân phối 1 file. Quyết định dùng Bun `--compile` đóng gói server (TypeScript), `zca-js`, `bun:sqlite` và asset Web UI thành một file `.exe` Windows x64; khi chạy, server chỉ nghe `127.0.0.1` và tự mở UI trên trình duyệt mặc định; toàn bộ dữ liệu (phiên Zalo, SQLite, tệp của đợt gửi) nằm trong thư mục `data/` cạnh file exe.

## Considered Options

- **Electron/Tauri**: bị loại — exe lớn hơn, thêm toolchain WebView/native; không cần cửa sổ desktop riêng.
- **Node.js + pkg/SEA**: bị loại — Bun compile hỗ trợ sẵn nhúng asset và `bun:sqlite`, ít bước build hơn.
- **Cài đặt kèm runtime (Node/Bun)**: bị loại — trái yêu cầu 1 file thực thi portable.

## Consequences

- Chỉ build cho Windows x64; macOS/Linux sẽ cần build riêng nếu sau này cần.
- Exe chưa ký số nên Windows SmartScreen có thể cảnh báo "Unknown publisher" ở lần chạy đầu.
- `data/` phải nằm ở thư mục ghi được; exe đặt trong Program Files sẽ lỗi khi tạo `data/`.
- Không dùng native module (tránh `sharp`); metadata ảnh cho `zca-js` được đọc bằng JS thuần.
- Mỗi máy/người dùng tự đăng nhập QR tài khoản Zalo của mình; không nhúng cookie/tài khoản vào exe.
