"""Build a self-contained setup using Windows' .NET Framework compiler. Does not install."""
from pathlib import Path
import base64,hashlib,json,zipfile,subprocess,sys
if len(sys.argv)>2 or (len(sys.argv)==2 and sys.argv[1]!='--update-only'):
 raise SystemExit('Usage: build_installer.py [--update-only]')
update_only=sys.argv[1:]==['--update-only']
root=Path(__file__).resolve().parents[1]
output=root/'outputs';output.mkdir(exist_ok=True)
manifest=json.loads((root/'manifest.json').read_text())
version=manifest['version']
extension_id=''.join(chr(ord('a')+n) for byte in hashlib.sha256(base64.b64decode(manifest['key'])).digest()[:16] for n in (byte>>4,byte&15))
if extension_id!='nmhikenlhbfgbohbfbjamjmhcfmeclfa' or (root/'installer/extension-id.txt').read_text().strip()!=extension_id:
 raise ValueError('manifest.key changed: refusing to publish an extension with a new Chrome ID')
names=['manifest.json','segretario.js','background.js','lab_catalog.json','paddle_sandbox.html','paddle_sandbox.js','README.txt','VERIFICA_PADDLEOCR_BROWSER.ps1','PaddleOCR_Browser/paddleocr_bridge.mjs']
names += [p.relative_to(root).as_posix() for p in (root/'vendor').rglob('*') if p.is_file()]
for content_script in json.loads((root/'manifest.json').read_text())['content_scripts']:
 for script in content_script['js']:
  if script not in names:raise ValueError(f'Content script missing from update inventory: {script}')
assert len(names)==len(set(names))
assert all('..' not in Path(n).parts for n in names)
inventory={'version':version,'files':[{'path':n,'sha256':hashlib.sha256((root/n).read_bytes()).hexdigest()} for n in names]}
update=output/'segretario-mmg-update.zip'
with zipfile.ZipFile(update,'w',zipfile.ZIP_DEFLATED,compresslevel=6) as z:
 z.writestr('inventory.json',json.dumps(inventory,indent=2))
 for n in names:z.write(root/n,'extension/'+n)
# Independent archive re-read, hash and privacy inventory checks.
with zipfile.ZipFile(update) as z:
 assert set(z.namelist())=={'inventory.json'}|{'extension/'+n for n in names}
 for f in inventory['files']:assert hashlib.sha256(z.read('extension/'+f['path'])).hexdigest()==f['sha256']
 assert not any(n.lower().endswith(('.pdf','.xlsx','.log')) or '/sn' in n for n in z.namelist())
if update_only:
 checksum=hashlib.sha256(update.read_bytes()).hexdigest()
 (output/(update.name+'.sha256')).write_text(checksum+'  '+update.name+'\n')
 print(json.dumps({'version':version,'extension_files':len(names),'update_bytes':update.stat().st_size}))
 sys.exit(0)
(root/'work').mkdir(exist_ok=True)
subprocess.run([sys.executable,str(root/'tools/build_transcription_host.py')],check=True)
transcription=output/f'SegretarioMMG-Trascrizione-{version}.zip'
package=root/'work/installer-package.zip'
with zipfile.ZipFile(package,'w',zipfile.ZIP_DEFLATED,compresslevel=6) as z:
 with zipfile.ZipFile(update) as u:
  for n in u.namelist():z.writestr('payload/'+n,u.read(n))
 z.write(root/'installer/Setup.ps1','Setup.ps1')
 z.write(root/'installer/Setup.Helpers.ps1','Setup.Helpers.ps1')
 for p in (root/'installer/runtime').glob('*'):
  if p.name not in {'Install-Transcription.ps1','Remove-Transcription.ps1'}:z.write(p,'runtime/'+p.name)
 with zipfile.ZipFile(transcription) as module:
  for n in module.namelist():z.writestr('transcription/'+n,module.read(n))
csc=Path('C:/Windows/Microsoft.NET/Framework64/v4.0.30319/csc.exe')
exe=output/f'SegretarioMMG-Setup-{version}.exe'
subprocess.run([str(csc),'/nologo','/target:winexe','/platform:x64',f'/out:{exe}',f'/win32manifest:{root / "installer/launcher.manifest"}',f'/resource:{package},package.zip','/reference:System.IO.Compression.FileSystem.dll','/reference:System.Windows.Forms.dll','/reference:System.Drawing.dll','/reference:System.Web.Extensions.dll',str(root/'installer/Launcher.cs')],check=True)
with zipfile.ZipFile(package) as z:
 assert 'Setup.ps1' in z.namelist() and 'Setup.Helpers.ps1' in z.namelist() and 'runtime/Startup.ps1' in z.namelist()
 assert 'runtime/Uninstall.ps1' in z.namelist() and 'runtime/Uninstall.Helpers.ps1' in z.namelist()
 assert 'runtime/Update.Protocol.Helpers.ps1' in z.namelist()
manual=output/f'SegretarioMMG-Aggiorna-{version}.zip'
manual_names=['Aggiorna-Segretario.bat','Update.ps1','Download.Helpers.ps1','Update.Console.Helpers.ps1','Uninstall.Helpers.ps1','Repair.ChromeRegistration.ps1','settings.json']
with zipfile.ZipFile(manual,'w',zipfile.ZIP_DEFLATED) as z:
 for n in manual_names:z.write(root/'installer/runtime'/n,n)
with zipfile.ZipFile(manual) as z:assert set(z.namelist())==set(manual_names)
for p in [exe,update,manual,transcription]:
 (output/(p.name+'.sha256')).write_text(hashlib.sha256(p.read_bytes()).hexdigest()+'  '+p.name+'\n')
print(json.dumps({'version':version,'extension_files':len(names),'installer_bytes':exe.stat().st_size,'update_bytes':update.stat().st_size}))
