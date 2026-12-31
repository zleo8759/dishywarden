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

<table>
  <tr>
    <th width="72%">Đăng nhập từ xa và mã QR</th>
    <th width="28%">Đăng nhập trên điện thoại</th>
  </tr>
  <tr>
    <td><img src="docs/images/vi/remote-login.png" alt="Đăng nhập từ xa và mã QR"></td>
    <td><img src="docs/images/vi/sign-in.png" alt="Đăng nhập trên điện thoại"></td>
  </tr>
</table>

<sub>Ảnh chụp màn hình dùng dữ liệu mô phỏng.</sub>

## Tính năng

- **Bảng điều khiển thời gian thực**: độ trễ, thông lượng, mất gói, chất lượng tín hiệu, che khuất và tình trạng thiết bị, cập nhật mỗi giây.
- **Lịch sử**: mọi mẫu đo được lưu cục bộ trong SQLite, để bạn xem lại hàng giờ, hàng ngày hoặc hàng tuần.
- **Phân tích**: bản đồ che khuất bầu trời, hướng dẫn căn chỉnh chảo, radar các vệ tinh Starlink trong tầm nhìn và chẩn đoán nguyên nhân gốc.
- **Cảnh báo và thông báo**: hơn 20 quy tắc có sẵn cùng các đầu dò mạng do bạn tự đặt, gửi qua email hoặc webhook (Telegram, Feishu, Bark, Home Assistant và các dịch vụ khác).
- **Nhiều địa điểm** trên một bảng điều khiển, qua SSH, một agent DishyWarden từ xa hoặc máy chủ chuyển tiếp trên đám mây.
- **Đăng nhập từ xa** (mặc định tắt): xem trạng thái chảo từ điện thoại hoặc máy tính khác bằng token API hoặc mã QR. Không cần IP công khai nhờ kết nối chuyển tiếp được mã hóa đầu cuối; các thiết bị khác chỉ xem được, không đổi được cài đặt.
- **7 ngôn ngữ**: tiếng Anh, tiếng Trung, tiếng Nhật, tiếng Hàn, tiếng Việt, tiếng Pháp và tiếng Đức.

## Bảo mật dữ liệu

- **Lưu trên máy tính của bạn**: dữ liệu đo, lịch sử, vị trí và cài đặt nằm trong cơ sở dữ liệu SQLite cục bộ. Không cần tạo tài khoản. Trên Linux và macOS, chỉ người dùng của bạn đọc được các tệp này; trên Windows, chúng nằm trong thư mục người dùng của bạn.
- **Được gửi theo mặc định**: heartbeat được mã hóa đến máy chủ đám mây của DishyWarden, gồm ID thiết bị (một mã băm, không phải ID của chính chảo), khóa bí mật ngẫu nhiên của thiết bị, địa chỉ IP công khai, chu kỳ gửi và ngôn ngữ giao diện. Heartbeat không chứa dữ liệu đo hay vị trí. DishyWarden cũng tải dữ liệu quỹ đạo vệ tinh từ CelesTrak và kiểm tra bản cập nhật trên npm.
- **Chỉ gửi khi bạn bật**: cảnh báo được gửi đến địa chỉ email hoặc webhook bạn nhập, còn các đầu dò mạng kết nối tới những đích bạn đặt. Nếu bạn muốn đám mây thông báo khi địa điểm mất kết nối, máy chủ đám mây cũng nhận địa chỉ email và URL webhook đó.
- **Truy cập từ thiết bị khác** mặc định tắt. Khi bật, cần có token API, và phải dùng HTTPS nếu truy cập từ ngoài mạng của bạn. Các thiết bị khác chỉ xem được.
- **Chuyển tiếp qua đám mây**: dữ liệu được mã hóa giữa trình duyệt và máy tính của bạn. Khóa của chứng chỉ chỉ nằm trên máy tính của bạn, nên máy chủ đám mây không đọc được dữ liệu.
- **Những gì bạn cần tự bảo vệ**: mật khẩu SSH, mật khẩu email và token API được lưu không mã hóa trong cơ sở dữ liệu cục bộ, vì vậy đừng chia sẻ thư mục dữ liệu (`~/.config/sl-monitor`) hoặc các bản sao lưu của nó. Ai dùng được máy tính này đều mở được DishyWarden mà không cần đăng nhập.
- **Xóa dữ liệu**: chọn thời gian lưu lịch sử trong phần cài đặt; `dishywarden uninstall --purge` xóa toàn bộ dữ liệu cục bộ.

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

**Docker** (Linux, x64 và arm64):

```bash
docker run -d --name dishywarden --restart unless-stopped --network host \
  -v dishywarden:/home/node/.config/sl-monitor dishywarden/dishywarden
```

Với Docker Desktop trên Windows và macOS, Compose và cách cập nhật, xem [hướng dẫn sử dụng](docs/DishyWarden-User-Manual.md#34-docker) (tiếng Anh).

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
