# frozen_string_literal: true

require 'securerandom'
require 'tmpdir'
require 'timeout'

# Only an extension and raw bytes cross the
# loopback boundary. User-controlled names are never used as local paths.
class DocumentImport
  MAX_FILE = 16 * 1024 * 1024
  MAX_TEXT = 1024 * 1024
  FORMATS = %w[pdf docx doc png jpg jpeg webp heic heif tif tiff gif].freeze

  def initialize(hosts)
    @tokens = hosts.map { |host| [host, SecureRandom.hex(32)] }.to_h
    @slot = Mutex.new
  end

  def call(req, res)
    res['Content-Type'] = 'application/json; charset=utf-8'
    res['Cache-Control'] = 'no-store'
    # A refused upload should not be drained by WEBrick for connection reuse.
    res.keep_alive = false
    token = @tokens.fetch(req['host'].downcase)
    if req.path == '/_thesislab/import/session' && req.request_method == 'GET'
      raise BridgeError.new(403, '请求须来自本机工作台。') unless req['x-thesislab-client'] == '1'
      res.body = JSON.generate(token: token, busy: @slot.locked?)
      return
    end
    format = req.path.delete_prefix('/_thesislab/import/')
    raise BridgeError.new(404, '未知导入格式。') unless req.request_method == 'POST' && FORMATS.include?(format)
    unless req['x-thesislab-token'] == token
      raise BridgeError.new(403, '本机导入授权无效，请从工作台重新选择文件。')
    end
    raise BridgeError.new(415, '导入需要二进制文件。') unless req['content-type'] == 'application/octet-stream'
    length = req['content-length'].to_s
    unless !req['transfer-encoding'] && /\A\d+\z/.match?(length) && length.to_i.between?(1, MAX_FILE)
      raise BridgeError.new(413, '文件须为 1 字节至 16 MiB，请拆分后重试。')
    end
    raise BridgeError.new(409, '本机正在提取另一份文件，请稍后重试。') unless @slot.try_lock
    begin
      Dir.mktmpdir('thesislab-import-') do |dir|
        path = File.join(dir, "input.#{format}")
        Timeout.timeout(20) do
          File.open(path, 'wb', 0o600) { |f| req.body { |chunk| f.write(chunk) } }
        end
        raise BridgeError.new(400, '文件读取不完整。') unless File.size(path) == length.to_i
        res.body = JSON.generate(extract(format, path))
      end
    ensure
      @slot.unlock
    end
  rescue Timeout::Error
    res.status = 408
    res.body = JSON.generate(error: '本机导入超时，请拆分文件后重试。')
  rescue BridgeError => e
    res.status = e.status
    res.body = JSON.generate(error: e.message)
  rescue StandardError
    res.status = 500
    res.body = JSON.generate(error: '本机导入失败，请检查启动器和命令行工具。')
  end

  def extract(format, path)
    if format == 'doc'
      unless File.binread(path, 8) == ["d0cf11e0a1b11ae1"].pack('H*')
        raise BridgeError.new(422, '无法读取此 DOC，请用 Word 另存为 DOCX。')
      end
      cmd = %w[/usr/bin/textutil -noload -format doc -convert txt -encoding UTF-8 -stdout] + [path]
    elsif format == 'docx'
      cmd = ['/usr/bin/python3', '-I', File.join(__dir__, 'docx_import.py'), path]
    else
      cmd = ['/usr/bin/swift', File.join(__dir__, 'document_import.swift'), format, path]
    end
    # Cap the pipe, including JSON escaping, without restricting the compiler's
    # module cache. A new process group lets the deadline cover child processes.
    reader, writer = IO.pipe
    raw, status = nil
    begin
      env = ENV['TMPDIR'] && Dir.exist?(ENV['TMPDIR']) ? {} : {'TMPDIR' => Dir.tmpdir, 'TMP' => nil, 'TEMP' => nil}
      pid = Process.spawn(env, *cmd, in: File::NULL, out: writer, err: File::NULL, pgroup: true)
      writer.close
      Timeout.timeout(100) do
        raw = reader.read(8 * MAX_TEXT + 1) || ''
        raise BridgeError.new(413, '提取正文过大，请拆分后重试。') if raw.bytesize > 8 * MAX_TEXT
        _, status = Process.wait2(pid)
        pid = nil
      end
    ensure
      reader.close
      writer.close unless writer.closed?
      if pid
        Process.kill('KILL', -pid) rescue nil
        Process.wait(pid) rescue nil
      end
    end
    unless status.success?
      message = format == 'doc' ? '无法读取此 DOC，请用 Word 另存为 DOCX。' : '本机提取失败，请检查文件及 Mac 命令行工具。'
      raise BridgeError.new(422, message)
    end
    raw.force_encoding('UTF-8')
    result = format == 'doc' ? {'text' => raw, 'detail' => '已提取 Word 文字，内嵌图片未识别，表格布局请对照原件。'} : JSON.parse(raw)
    raise BridgeError.new(422, result['error']) if result['error']
    text = result.fetch('text')
    raise BridgeError.new(413, '提取正文超过 1 MiB，请拆分后重试。') if text.bytesize > MAX_TEXT
    unless text.valid_encoding? && !text.include?("\x00") && text.match?(/[^[:space:]]/)
      raise BridgeError.new(422, '文件中没有可用正文。')
    end
    result
  end
end
