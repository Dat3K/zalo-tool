# Zalo Tool

Công cụ Windows chạy cục bộ để gửi tin nhắn Zalo **1-1** tới danh sách liên hệ (bạn bè và người lạ), nội dung có **Cá nhân hoá** theo từng người và **Biến thể** câu chữ. Ứng dụng được đóng gói thành một file `.exe` portable, giao diện mở trên trình duyệt mặc định.

> **Cảnh báo:** Công cụ dùng thư viện không chính thức `zca-js` (mô phỏng Zalo Web) trên tài khoản Zalo cá nhân. Zalo có thể giới hạn tần suất, tạm khoá hoặc ban tài khoản. Công cụ có thể gửi tới Người lạ chưa kết bạn và gửi lời mời kết bạn; hãy tự chịu trách nhiệm về danh sách và nội dung, tránh lạm dụng/spam. Xem quyết định và đánh đổi tại [`docs/adr/0001-zca-js-main-account.md`](docs/adr/0001-zca-js-main-account.md) và [`docs/adr/0003-nguoi-la-va-dot-ket-ban.md`](docs/adr/0003-nguoi-la-va-dot-ket-ban.md).

## Tính năng

- Đăng nhập Zalo bằng mã QR; lưu phiên cục bộ, có nút **Đăng xuất** để xoá phiên.
- Nhập danh sách **CSV (UTF-8)** hoặc **Excel `.xlsx` / `.xls`**; tải file mẫu ngay trong giao diện.
- Đối chiếu Người nhận với danh sách bạn bè của Tài khoản gửi **một lần** (`getAllFriends()`), chuẩn hoá SĐT `0`/`+84`. Người lạ không khớp bạn bè: dùng `zalo_uid` có sẵn, hoặc tra `findUser(sdt)` lúc import (có cache; tốn quota tra cứu SĐT của Zalo, khoảng 40 lượt/tháng theo báo cáo cộng đồng).
- Tự phát hiện dòng trùng, dòng thiếu định danh / không tìm thấy; dòng lỗi/trùng bị bỏ qua và hiển thị rõ trước khi gửi.
- Người bị chặn tin nhắn từ người lạ (Zalo trả "Không thể nhận tin nhắn từ bạn" ở bước gửi nội dung đầu tiên) được đánh dấu **Cần kết bạn**; khi đợt gốc hoàn tất, họ được chuyển sang một **Đợt kết bạn** nháp riêng để gửi **Lời mời kết bạn** kèm **Lời chào kết bạn** (Cá nhân hoá + Biến thể, tối đa 150 ký tự sau khi render, không đính kèm), có nút "Gửi tất cả" và nút "Kết bạn" từng dòng.
- **Mẫu tin** có placeholder `{{cột}}`, giá trị mặc định `{{cột|giá trị}}` và biến thể ngẫu nhiên `{A|B|C}`.
- **Tệp đính kèm** dùng chung cho cả Đợt gửi (ảnh, GIF, video, tệp thường) trong giới hạn `sharefile` của Zalo (Đợt kết bạn không có tệp đính kèm).
- **Xem trước** nội dung thực tế của 5 Người nhận đầu tiên và bước xác nhận trước khi gửi.
- Gửi tuần tự có delay ngẫu nhiên, nghỉ dài định kỳ; khi Zalo giới hạn tần suất thì thử lại 3 lần, tạm hoãn Người nhận bị giới hạn xuống cuối hàng chờ để gửi tiếp người khác, và chỉ tạm dừng đợt 15 phút khi 3 Người nhận liên tiếp vẫn bị giới hạn.
- Lưu trạng thái từng Người nhận trong SQLite (kể cả trạng thái **Gửi một phần**); tạm dừng / tiếp tục và chạy tiếp sau khi mở lại ứng dụng mà không gửi trùng text.
- Báo cáo trên giao diện: trạng thái từng Người nhận, lý do lỗi, tổng hợp cuối đợt và lịch sử các Đợt gửi / Đợt kết bạn đã hoàn tất; liên kết qua lại giữa Đợt gửi gốc và Đợt kết bạn.
- Xuất kết quả đợt hiện tại ra file Excel `.xlsx` (nút **Xuất Excel** trong báo cáo, gồm sheet Tổng quan và Chi tiết từng Người nhận kèm dữ liệu gốc từ file danh sách).
- Tự kiểm tra bản cập nhật qua manifest HTTPS, tải bản mới có xác minh SHA-256/chữ ký Ed25519 (ưu tiên bản vá delta nhỏ, tự chuyển sang tải đầy đủ nếu không có/lỗi), tự thay tệp và khởi động lại (khôi phục bản cũ nếu bản mới lỗi).

## Chạy bản `.exe`

1. Chép `dist/zalo-tool.exe` ra thư mục **ghi được** (Desktop, ổ `D:\`, USB...). Không đặt trong `Program Files` vì ứng dụng cần tạo thư mục `data/` cạnh file `.exe`.
2. Chạy `zalo-tool.exe`. Ứng dụng khởi động server chỉ nghe `127.0.0.1` và tự mở giao diện trên trình duyệt mặc định. Lần chạy đầu Windows SmartScreen có thể cảnh báo "Unknown publisher" (file chưa ký số) — chọn **Run anyway**.
3. Quét mã QR bằng ứng dụng Zalo trên điện thoại để đăng nhập.
4. Bấm **Bắt đầu đợt gửi mới**, tải file mẫu CSV/XLSX trong giao diện, điền danh sách rồi thực hiện 3 bước: Danh sách → Mẫu tin & tệp → Xem trước & gửi. Nếu đợt phát sinh người **Cần kết bạn**, ứng dụng tự tạo **Đợt kết bạn** riêng với 2 bước: Lời chào kết bạn → Xem trước & gửi lời mời.
5. Đóng tab trình duyệt **không** dừng đợt gửi. Bấm lại `zalo-tool.exe` sẽ mở lại giao diện của tiến trình đang chạy; dùng nút **Thoát ứng dụng** trong giao diện để tắt hẳn.

Yêu cầu: **Windows x64**. Không cần cài Bun, Node hay Chrome; chỉ cần một trình duyệt hiện đại để mở giao diện.

## Cập nhật ứng dụng

- Khi bản `.exe` đã cấu hình nguồn cập nhật, ứng dụng kiểm tra manifest một lần lúc khởi động (chạy nền, không chặn giao diện); nút **Kiểm tra cập nhật** nằm ở chân trang.
- Luồng cập nhật: manifest báo bản mới → **Tải bản mới** (hiện tiến độ, tải vào `data/updates/`) → **Cập nhật & khởi động lại** (tạm dừng đợt gửi đang chạy, tắt ứng dụng, helper PowerShell chờ tiến trình thoát, đổi tệp cũ thành `<tên-exe>.old`, thay tệp mới rồi khởi động lại).
- Cập nhật delta: nếu manifest có mục `patches` khớp phiên bản hiện tại **và** SHA-256 của file `.exe` đang chạy, ứng dụng chỉ tải bản vá (thường vài chục–vài trăm KB thay vì ~117 MB), kiểm tra SHA-256 của bản vá, áp bản vá lên `.exe` hiện tại (định dạng `ZTPATCH1`) rồi kiểm tra SHA-256 + kích thước của `.exe` mới theo manifest đã ký. Nếu không có bản vá khớp, bản vá tải/áp lỗi hoặc `.exe` hiện tại bị chỉnh sửa, ứng dụng tự động chuyển sang tải đầy đủ `.exe` và vẫn kiểm tra SHA-256 + chữ ký như cũ.
- Bản `.exe` cũ hơn bản đầu tiên hỗ trợ bản vá sẽ bỏ qua trường `patches` (chữ ký manifest cũ vẫn hợp lệ) và tải đầy đủ một lần; các bản sau đó dùng được bản vá.
- Nếu bản mới thoát ngay sau khi khởi động (ví dụ tệp lỗi hoặc thiếu quyền ghi), helper tự khôi phục bản cũ và mở lại. Log ghi tại `data/updates/apply-update.log`.
- Dữ liệu trong `data/` được giữ nguyên. Bản `.old` được dọn 10 giây sau khi bản mới khởi động thành công. Thư mục chứa `.exe` phải ghi được (không đặt trong `Program Files`).
- Chạy bằng `bun run start` (không phải bản `.exe`) vẫn kiểm tra/tải được nhưng không tự thay tệp; nút cập nhật bị ẩn kèm giải thích.
- Manifest và tệp tải phải dùng HTTPS; HTTP chỉ được phép với loopback (`127.0.0.1`/`localhost`) để thử nghiệm.

### Cấu hình nguồn cập nhật

Điền vào `package.json` trước khi build (giá trị được nhúng vào `.exe`):

```json
"zaloTool": {
  "updateUrl": "https://example.com/zalo-tool/latest.json",
  "updatePublicKey": "<base64 SPKI DER của khóa Ed25519>"
}
```

- Để trống `updateUrl` → nút kiểm tra cập nhật bị tắt. Đổi cấu hình phải build lại `.exe`.
- Khi phát triển/kiểm thử có thể ghi đè bằng biến môi trường `ZALOTOOL_UPDATE_URL` và `ZALOTOOL_UPDATE_PUBLIC_KEY`.
- Nếu có `updatePublicKey`, manifest **bắt buộc** có chữ ký Ed25519 hợp lệ. Nếu chưa cấu hình khóa, ứng dụng chỉ kiểm tra SHA-256 qua HTTPS; nên dùng khóa ký cho bản phát hành thật.
- URL trong manifest phải là URL tuyệt đối dùng HTTPS.

Manifest (`latest.json`):

```json
{
  "version": "1.2.0",
  "url": "https://example.com/zalo-tool/zalo-tool.exe",
  "sha256": "<64 ký tự hex thường>",
  "size": 117651456,
  "notes": "Mô tả thay đổi",
  "publishedAt": "2026-12-29T08:00:00.000Z",
  "patches": [
    {
      "fromVersion": "1.1.0",
      "fromSha256": "<SHA-256 của zalo-tool.exe bản 1.1.0>",
      "url": "https://example.com/zalo-tool/zalo-tool-1.1.0-to-1.2.0.patch",
      "sha256": "<64 ký tự hex của tệp bản vá>",
      "size": 83421
    }
  ],
  "patchesSignature": "<base64 Ed25519>",
  "signature": "<base64 Ed25519>"
}
```

- `version` dạng `x.y.z`, phải lớn hơn phiên bản hiện tại để có cập nhật; `size` là số byte; `notes`, `publishedAt`, `signature` có thể bỏ nếu không dùng khóa ký.
- `signature` là Ed25519 trên payload canonical của manifest (các dòng nối bằng `\n`, không có `\n` cuối): `zalo-tool-update-v1`, `version`, `url`, `sha256`, `size`, `notes` (hoặc rỗng), `publishedAt` (hoặc rỗng). Payload này giữ nguyên để tương thích với bản `.exe` cũ (bản cũ bỏ qua `patches`).
- `patches` (tuỳ chọn, tối đa 16 mục, mỗi `fromVersion` một mục) liệt kê bản vá từ bản cũ lên bản trong manifest; `fromVersion` phải nhỏ hơn `version`.
- Nếu có `updatePublicKey` và manifest có `patches`, **bắt buộc** có `patchesSignature`: Ed25519 trên payload canonical `zalo-tool-update-patches-v1`, `version`, `sha256`, `size`, rồi với từng bản vá đã sắp xếp theo `fromVersion`: `fromVersion`, `fromSha256`, `url`, `sha256`, `size` (mỗi giá trị một dòng). `bun run make-manifest` tự tạo cả hai chữ ký.
- Bản vá dùng định dạng nhị phân `ZTPATCH1` (lệnh COPY từ `.exe` cũ + ADD dữ liệu nén deflate); khi áp dụng, ứng dụng kiểm tra SHA-256 file gốc, SHA-256 bản vá, SHA-256 và kích thước file đích.

Quy trình phát hành:

```bash
# Một lần: sinh cặp khóa Ed25519
bun run make-manifest -- --generate-key
# Gán PUBLIC KEY vào package.json > zaloTool.updatePublicKey; giữ PRIVATE KEY bí mật, không commit

# Tăng "version" trong package.json (APP_VERSION đọc từ đây), rồi build
bun run build:exe

# Tạo manifest (mặc định đọc dist/zalo-tool.exe, ghi dist/latest.json)
ZALOTOOL_UPDATE_SIGNING_KEY="<PRIVATE KEY base64>" bun run make-manifest -- \
  --url "https://example.com/zalo-tool/zalo-tool.exe" \
  --notes "Mô tả thay đổi"

# Tạo kèm bản vá từ bản cũ (lặp lại --patch cho từng phiên bản cũ muốn hỗ trợ)
# cú pháp: --patch "<fromVersion>|<đường dẫn exe cũ>|<url bản vá>"
# make-manifest ghi bản vá ra dist/zalo-tool-<fromVersion>-to-<version>.patch
ZALOTOOL_UPDATE_SIGNING_KEY="<PRIVATE KEY base64>" bun run make-manifest -- \
  --url "https://example.com/zalo-tool/zalo-tool.exe" \
  --patch "1.1.0|.tmp/old/zalo-tool-1.1.0.exe|https://example.com/zalo-tool/zalo-tool-1.1.0-to-1.2.0.patch" \
  --notes "Mô tả thay đổi"
```

Sau đó upload `dist/zalo-tool.exe`, các tệp bản vá `dist/zalo-tool-*-to-*.patch` và `dist/latest.json` lên host HTTPS. Có thể đổi tệp vào `--file`/`--out` hoặc version vào `--version` nếu cần. Trên PowerShell, đặt khóa bằng `$env:ZALOTOOL_UPDATE_SIGNING_KEY="..."` trước khi chạy lệnh.

## Định dạng file danh sách

Mỗi dòng là một Người nhận. Cần ít nhất một trong hai cột định danh:

| Cột | Ý nghĩa |
| --- | --- |
| `zalo_uid` | UID Zalo của người nhận (ưu tiên nếu có) |
| `sdt` | Số điện thoại Zalo; chuẩn hoá `0`/`+84`, đối chiếu danh sách bạn bè rồi tra `findUser(sdt)` nếu đó là Người lạ |
| Các cột khác | Dữ liệu tuỳ ý, dùng làm placeholder `{{tên_cột}}` |

- Mỗi dòng phải có `zalo_uid` hoặc `sdt`. Công cụ khớp bạn bè theo `zalo_uid` trước, rồi theo `sdt`. Nếu không khớp bạn bè: có `zalo_uid` thì dùng thẳng UID đó (UID Zalo phụ thuộc tài khoản đang nhìn; UID không hợp lệ có thể bị Zalo trả mã `114`); chỉ có `sdt` thì gọi `findUser(sdt)` lúc import (không tìm thấy → **Không hợp lệ**; lỗi giới hạn tần suất/mạng khi tra cứu → dừng import và báo lỗi).
- Tên cột không phân biệt chữ hoa/thường khi đối chiếu placeholder; file không được có tiêu đề trùng nhau.
- Dòng trùng (cùng một Người nhận sau khi đối chiếu) chỉ gửi **một lần**. Dòng thiếu định danh hoặc không tìm thấy người dùng Zalo bị đánh dấu **Không hợp lệ** và bỏ qua; Người lạ vẫn hợp lệ để gửi trực tiếp.
- File mẫu có sẵn trong giao diện ở bước 1 (`mau-danh-sach.csv`, `mau-danh-sach.xlsx`).
- Excel thường tự bỏ số `0` đầu khi gõ SĐT vào ô định dạng General (`09384...` thành `9384...`). Công cụ tự khôi phục `0` cho số di động 9 chữ số (đầu 3/5/7/8/9) và số cố định bị cắt còn 10 chữ số (đầu 2); file mẫu XLSX đã định dạng cột `sdt` là Text. Vẫn nên định dạng cột `sdt` là **Text** hoặc gõ dấu `'` trước số khi nhập Excel.

## Mẫu tin: Placeholder & Biến thể

- **Placeholder:** `{{ten_cot}}` lấy dữ liệu từ cột `ten_cot`; `{{ten_cot|bạn}}` dùng `bạn` khi ô trống hoặc thiếu cột.
- Thiếu dữ liệu và **không** có mặc định → Người nhận đó bị chặn ở bước kiểm tra (đánh dấu Không hợp lệ, không gửi). Thiếu hẳn cột được tham chiếu (không có mặc định) → Mẫu tin báo lỗi và không cho bắt đầu gửi.
- **Biến thể:** `{Chào|Xin chào|Chào bạn}` chọn ngẫu nhiên một phương án cho mỗi Người nhận. Không hỗ trợ biến thể lồng nhau; chỉ đoạn trong `{ }` có ít nhất một dấu `|` mới được coi là biến thể (còn lại giữ nguyên, ví dụ `{100k}`).
- Biến thể được chọn một lần khi lưu/xem trước và cố định cho từng Người nhận để bản xem trước khớp nội dung gửi.
- Giá trị được chèn từ dữ liệu **không** bị hiểu nhầm là placeholder hay biến thể.

## Đợt kết bạn & lời mời kết bạn

- Khi gửi text hoặc caption ở bước đầu tiên (chưa có nội dung nào tới người nhận) mà Zalo trả lỗi "Không thể nhận tin nhắn từ bạn", Người nhận đó được đánh dấu **Cần kết bạn**. Dòng này vẫn hiện trong báo cáo đợt gốc (kèm liên kết sang Đợt kết bạn), không tính vào số sẽ gửi và không gửi lại khi chạy tiếp; đợt gốc hoàn tất khi hết người gửi được.
- Khi đợt gốc hoàn tất, mỗi đợt tạo một **Đợt kết bạn** nháp riêng (1-1) chứa các Người nhận **Cần kết bạn** (giữ dữ liệu cột để cá nhân hoá lời chào).
- **Lời chào kết bạn** dùng cùng cơ chế placeholder/biến thể; kiểm tra cứng sau khi render: quá **150 ký tự** (Unicode) → Người nhận đó bị đánh dấu **Không hợp lệ** và không gửi. Không có tệp đính kèm.
- Đợt kết bạn chạy cùng cơ chế delay/nghỉ/tạm dừng/tiếp tục/cooldown và xử lý giới hạn tần suất; có nút "Gửi tất cả" và nút "Kết bạn" từng dòng (khoá khi đợt đang chạy). Dòng đã gửi thành công không gửi lại; dòng lỗi gửi lại được bằng nút **Kết bạn**. Nút **Kết bạn** thủ công dùng chung logic thử lại, hàng chờ sau, chuỗi 3 người liên tiếp và không bị khoá bởi thời gian cooldown.
- Chống trùng: đối chiếu danh sách bạn bè đã đồng bộ để bỏ qua người đã là bạn; xử lý mã Zalo khi gửi lời mời: `225` = đã là bạn bè, `222` = họ đã gửi lời mời trước (tính thành công), `215` = lỗi; dedupe theo UID trong đợt.
- Kết quả chỉ ghi "Đã gửi lời mời" hoặc "Lỗi" (không theo dõi chấp nhận kết bạn). Sau khi được chấp nhận, người đó trở thành Liên hệ đã đồng ý nhưng **không** tự động nhận Mẫu tin gốc; muốn gửi tin thì tạo Đợt gửi mới.

## Tệp đính kèm

- Bộ ảnh/tệp dùng chung cho cả Đợt gửi; kiểm tra số lượng, kích thước và định dạng bị chặn theo `sharefile` của Zalo **trước khi gửi Người nhận đầu tiên**.
- Một ảnh đơn `jpg/jpeg/png/webp` + nội dung → gửi thành **1 tin** (nội dung làm caption).
- Trường hợp khác (từ 2 tệp, GIF, video, tệp thường...) → gửi text thành tin riêng trước, rồi gửi tệp.
- Trạng thái theo dõi riêng phần text và phần tệp: nếu text đã gửi nhưng lỗi tệp → **Gửi một phần**; khi tiếp tục chỉ gửi phần tệp còn thiếu, không gửi lại text (retry tệp tối đa 1 lần cho lỗi mạng).

## Tốc độ, giới hạn & xử lý lỗi

- Mặc định: delay ngẫu nhiên **15–30 giây** giữa các Người nhận; nghỉ **3 phút sau mỗi 25 Người nhận**; có thể chỉnh trong giao diện nhưng delay tối thiểu **10 giây**; cảnh báo khi đợt > **200 Người nhận**.
- **Giới hạn tần suất** (mã `221`, "Vượt quá số request cho phép", hoặc response không có `msgId`): mỗi lần gửi **thử lại 3 lần**, cách nhau **5 giây**. Nếu vẫn bị giới hạn, Người nhận đó được **tạm hoãn** (vẫn hiển thị "Chờ thử lại", ghi chú rõ trong cột Ghi chú) và xếp xuống cuối hàng chờ; đợt tiếp tục với Người nhận kế tiếp.
  - Mỗi Người nhận có tối đa **2 lượt**: lượt chính + 1 lượt tự động ở hàng chờ sau (mỗi lượt vẫn thử lại 3 lần). Hết lượt mà vẫn bị giới hạn → **Lỗi** (hoặc **Gửi một phần** không thử lại nếu text đã tới và lỗi ở bước gửi tệp; text không bao giờ bị gửi lại).
  - **3 Người nhận liên tiếp** dùng hết các lần thử lại mà vẫn bị giới hạn (kể cả khi đã thành Lỗi ở lượt gửi lại; cùng một người chỉ chiếm một vị trí trong chuỗi) → đợt chuyển sang **tạm dừng do giới hạn tần suất 15 phút** và chuỗi đếm lại từ đầu. Mọi kết quả không phải giới hạn tần suất, hoặc tạm dừng/tiếp tục thủ công, cũng đặt lại chuỗi.
  - Nút **Tiếp tục** luôn bấm được khi đang tạm dừng do giới hạn: chạy tiếp ngay, bỏ qua thời gian chờ 15 phút (không tự động chạy lại sau 15 phút). Quy tắc áp dụng chung cho Đợt gửi, Đợt kết bạn và nút **Kết bạn** thủ công.
- Lỗi "Không thể nhận tin nhắn từ bạn" ở bước gửi nội dung đầu tiên (text hoặc caption) được đánh dấu **Cần kết bạn** và chuyển sang Đợt kết bạn khi đợt gốc hoàn tất; mã `123` với thông báo khác, mã `114` và lỗi khác được đánh dấu **Lỗi** rồi tiếp tục Người nhận kế tiếp. Lỗi gửi tệp sau khi text đã tới giữ trạng thái **Gửi một phần** (không phải Cần kết bạn).
- Lỗi mạng/timeout: tự retry **1 lần**; lỗi logic không retry.
- Tạm dừng giữa chừng hoặc thoát ứng dụng: tiến độ được lưu; bấm **Tiếp tục** để gửi nốt, không gửi lại người đã xong.
- Nếu ứng dụng bị tắt đột ngột khi đang gửi, lần mở sau Đợt gửi ở trạng thái tạm dừng để bạn chủ động tiếp tục.

## Dữ liệu cục bộ & bảo mật

- Mọi dữ liệu nằm trong thư mục `data/` **cạnh file `.exe`**:
  - `app.db` (SQLite): Đợt gửi, Đợt kết bạn, Người nhận, trạng thái, tệp đính kèm.
  - `credentials.json`: phiên đăng nhập Zalo đã lưu (cookie, imei, userAgent). **Không được chia sẻ thư mục `data/`** vì file này tương đương quyền truy cập tài khoản Zalo. Dùng **Đăng xuất** trong giao diện để xoá phiên.
  - `batches/<id>/attachments/`: bản sao tệp đính kèm của Đợt gửi.
  - `updates/`: bản cập nhật đã tải (`zalo-tool-<version>.exe`), tệp tạm của quá trình tải/vá (`.part`), script tạm `apply-update.ps1`, `launch-apply-update.cmd` và log `apply-update.log`.
- Server chỉ nghe `127.0.0.1`, kiểm tra `Host`/`Origin`; khi đã cấu hình `zaloTool.updateUrl`, ứng dụng gửi request GET tới máy chủ cập nhật (không gửi dữ liệu Người nhận hay phiên Zalo); ngoài ra chỉ có request tới Zalo khi đăng nhập/gửi tin.
- Báo cáo hiển thị trên giao diện và xuất được file Excel `.xlsx` (không có xuất CSV).

## Phát triển & build

Yêu cầu: [Bun](https://bun.sh) (đã kiểm thử với Bun 1.4.4) trên Windows x64.

```bash
bun install
bun run typecheck      # kiểm tra TypeScript
bun test               # unit + integration tests
bun run dev:ui         # (tuỳ chọn) Vite dev server, proxy /api -> 127.0.0.1:43117
bun run start          # chạy server dev tại http://127.0.0.1:43117
bun run build:ui       # build giao diện vào web-dist/
bun run build:exe      # build UI + đóng gói dist/zalo-tool.exe
bun run make-manifest -- --url "https://..." --notes "..."  # tạo manifest cập nhật (tuỳ chọn --file/--out/--patch)
bun run verify         # typecheck + test
```

Biến môi trường dùng cho phát triển/kiểm thử (không cần đặt khi dùng bình thường):

| Biến | Mặc định | Tác dụng |
| --- | --- | --- |
| `ZALOTOOL_MOCK_ZALO=1` | tắt | Chế độ mô phỏng: tự đăng nhập tài khoản mock, danh sách bạn bè mock (SĐT `0900000001`–`0900000003` khớp file mẫu), Người lạ mock (`0911000001` mở, `0911000002` chặn tin người lạ, `0911000003` lỗi kết bạn mã 215, `0911000004` chặn tin người lạ + lỗi kết bạn một lần), không gửi tin thật |
| `ZALOTOOL_DATA_DIR` | `data/` cạnh exe (dev: `./data`) | Ghi đè thư mục dữ liệu |
| `ZALOTOOL_PORT` | `43117` | Cổng HTTP local |
| `ZALOTOOL_NO_OPEN=1` | mở trình duyệt | Không tự mở trình duyệt |
| `ZALOTOOL_MIN_DELAY_SEC` | `10` | Hạ ngưỡng delay tối thiểu (chỉ dùng cho test/dev) |
| `ZALOTOOL_COOLDOWN_MS` | `900000` | Thời gian chờ đề xuất (15 phút) sau khi 3 Người nhận liên tiếp vẫn bị giới hạn tần suất; chỉ là thông tin vì nút Tiếp tục bỏ qua được |
| `ZALOTOOL_UPDATE_URL` | `zaloTool.updateUrl` | Ghi đè URL manifest cập nhật (dev/test) |
| `ZALOTOOL_UPDATE_PUBLIC_KEY` | `zaloTool.updatePublicKey` | Ghi đè public key Ed25519 (base64 SPKI DER) |

Bạn bè/người lạ mock đặc biệt để thử các luồng lỗi (chỉ ở chế độ mock): `0900000099` luôn giới hạn tần suất, `0900000094` giới hạn một lần, `0900000098` lỗi tệp một lần, `0900000095` lỗi mạng một lần, `0900000096`/`0911000002`/`0911000004` bị chặn tin nhắn (mã 123 → Cần kết bạn), `0900000097` lỗi gửi, `0911000003` gửi lời mời kết bạn lỗi mã 215, `0911000004` gửi lời mời lỗi một lần rồi thành công.

## Cấu trúc thư mục

```
src/            server Bun (HTTP API, SQLite, zca-js, batch send loop, template, import)
ui/             giao diện React + Vite (build ra web-dist/)
shared/         type dùng chung server/UI
tests/          unit + integration tests (bun:test)
scripts/        tạo manifest cập nhật (make-manifest.ts)
docs/adr/       quyết định kiến trúc (kênh gửi, đóng gói 1 file exe, Người lạ & Đợt kết bạn)
GLOSSARY.md     thuật ngữ domain (Người nhận, Người lạ, Đợt gửi, Đợt kết bạn, Cần kết bạn, Mẫu tin, Gửi một phần...)
dist/           file thực thi đã build (không nằm trong git)
```

## Ngoài phạm vi

Gửi vào nhóm; tự theo dõi chấp nhận kết bạn hoặc tự gửi lại Mẫu tin gốc sau khi kết bạn; hẹn giờ/scheduler chạy nền; tệp đính kèm riêng theo từng Người nhận; xuất báo cáo CSV; đa tài khoản Zalo trong một thư mục dữ liệu; macOS/Linux; ký số file `.exe`.
