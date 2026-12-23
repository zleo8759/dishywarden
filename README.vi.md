# DishyWarden

[English](README.md) | [简体中文](README.zh-CN.md) | [日本語](README.ja.md) | [한국어](README.ko.md) | **Tiếng Việt** | [Français](README.fr.md) | [Deutsch](README.de.md)

Phần mềm giám sát và phân tích cho chảo và bộ định tuyến Starlink. DishyWarden thu thập dữ liệu của chảo theo thời gian thực, lưu vào cơ sở dữ liệu cục bộ, chỉ ra nguyên nhân sự cố và cảnh báo khi có vấn đề.

<p align="center"><img src="docs/images/vi/dashboard.png" alt="Bảng điều khiển" width="720"></p>

<table>
  <tr>
    <th width="50%">Radar vệ tinh</th>
    <th width="50%">Bản đồ che khuất</th>
  </tr>
  <tr>
    <td><img src="docs/images/vi/satellites.png" alt="Radar vệ tinh"></td>
    <td><img src="docs/images/vi/obstruction.png" alt="Bản đồ che khuất"></td>
  </tr>
</table>

<sub>Ảnh chụp màn hình dùng dữ liệu mô phỏng.</sub>

## Tính năng

- **Bảng điều khiển thời gian thực**: độ trễ, thông lượng, mất gói, chất lượng tín hiệu, che khuất và tình trạng thiết bị, cập nhật mỗi giây.
- **Lịch sử**: mọi mẫu đo được lưu cục bộ trong SQLite, để bạn xem lại hàng giờ, hàng ngày hoặc hàng tuần.
- **Phân tích**: bản đồ che khuất bầu trời, hướng dẫn căn chỉnh chảo, radar các vệ tinh Starlink trong tầm nhìn và chẩn đoán nguyên nhân gốc.
- **Cảnh báo và thông báo**: hơn 20 quy tắc có sẵn cùng các đầu dò mạng do bạn tự đặt, gửi qua email hoặc webhook (Telegram, Feishu, Bark, Home Assistant và các dịch vụ khác).
- **Nhiều địa điểm** trên một bảng điều khiển, qua SSH hoặc một agent DishyWarden từ xa.
- **7 ngôn ngữ**: tiếng Anh, tiếng Trung, tiếng Nhật, tiếng Hàn, tiếng Việt, tiếng Pháp và tiếng Đức.

Mọi dữ liệu đều nằm trên máy tính của bạn. Không có gì được gửi ra ngoài trừ khi bạn bật thông báo hoặc giám sát nhịp tim qua đám mây.

## Cài đặt

**Gói di động** (khuyên dùng, đã kèm Node.js): tải về từ [Releases](https://github.com/zleo8759/dishywarden/releases), giải nén và chạy trình khởi động:

| Windows           | macOS                 | Linux              |
| ----------------- | --------------------- | ------------------ |
| `DishyWarden.exe` | `DishyWarden.command` | `./DishyWarden.sh` |

macOS: chương trình chưa được Apple ký; hãy đọc `README.txt` trong gói trước lần chạy đầu tiên. Linux cần glibc 2.29 trở lên (Debian 11, Ubuntu 20.04, RHEL 9 hoặc mới hơn).

**npm** (Node.js 22 trở lên):

```bash
npm install -g dishywarden --ignore-scripts
dishywarden
```

Sau đó mở <http://localhost:8731>. Nếu máy tính đang ở trong mạng Starlink, dữ liệu sẽ xuất hiện sau vài giây: chảo được tìm thấy ở địa chỉ chuẩn `192.168.100.1`.

## Lệnh thường dùng

Với gói di động, dùng trình khởi động thay cho `dishywarden`.

| Lệnh                                                | Chức năng                                          |
| --------------------------------------------------- | -------------------------------------------------- |
| `dishywarden start` / `stop` / `restart` / `status` | Điều khiển dịch vụ chạy nền                        |
| `dishywarden autostart enable`                      | Tự khởi động khi đăng nhập (Windows, macOS, Linux) |
| `dishywarden uninstall [--purge]`                   | Gỡ chương trình (`--purge` xóa cả dữ liệu của bạn) |

Bản đã cài sẽ tự cập nhật; có thể tắt tính năng này trong phần cài đặt.

## Tài liệu

[Hướng dẫn sử dụng](docs/DishyWarden-User-Manual.md) (tiếng Anh) trình bày mọi trang và cài đặt, các địa điểm từ xa, tệp cấu hình, cách xử lý sự cố và danh sách đầy đủ các cảnh báo.

## Phát triển

```bash
npm ci --ignore-scripts
npm run dev      # máy chủ tự tải lại, http://localhost:8731
npm run check    # tiêu đề giấy phép, lint, định dạng, kiểm tra kiểu, build, kiểm thử
```

## Giấy phép

[LGPL-3.0-or-later](COPYING.LESSER). Thông báo bên thứ ba: [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
