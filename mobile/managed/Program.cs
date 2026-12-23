// Static inspection only. Never load an inspected assembly into the CLR.
using System.Buffers.Binary;
using System.Reflection;
using System.Reflection.Emit;
using OperandType = System.Reflection.Emit.OperandType;
using System.Reflection.Metadata;
using System.Reflection.Metadata.Ecma335;
using System.Reflection.PortableExecutable;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using ICSharpCode.Decompiler;
using ICSharpCode.Decompiler.CSharp;
using ICSharpCode.Decompiler.Metadata;
using K4os.Compression.LZ4;

static partial class Program
{
    const int MiB=1024*1024;
    static readonly Regex FileName = new(@"^[\p{L}\d_][\p{L}\d._-]{0,156}$", RegexOptions.CultureInvariant);
    static readonly Regex Sensitive = new("secret|password|credential|authtoken|apikey|privatekey|licensing|keystore|connectionstring",RegexOptions.IgnoreCase);
    static readonly Regex Literal = new("(?s)(?:\"\"\".*?\"\"\"|@\"(?:\"\"|[^\"])*\"|\"(?:\\\\.|[^\"\\\\])*\"|/\\*.*?\\*/|//[^\\n]*)",
        RegexOptions.CultureInvariant,TimeSpan.FromMilliseconds(150));
    static readonly Dictionary<int,OpCode> Codes=typeof(OpCodes).GetFields(BindingFlags.Static | BindingFlags.Public)
        .Where(f=>f.FieldType==typeof(OpCode)).Select(f=>(OpCode)f.GetValue(null)!).ToDictionary(x=>(int)(ushort)x.Value);
    static int sourceBudget=9*MiB, outputBytes=0, typeBudget=8500, methodBudget=23500, callBudget=28000;
    record Module(string file, string name, string hash, string site, int bytes, string[] references, bool ui, string version);
    record Instruction(int pos, OpCode op, int arg);
    record Target(string type,string name,int definition,int parameterCount,bool instance,bool returns=false);
    static string Clip(string input,int limit=240)
    {
        if(input.Length>limit) input=input[..Math.Min(limit-1,input.Length)]+"…";
        return Regex.Replace(input,@"[\p{Cc}\p{Cf}]"," ").Trim();
    }
    static string Join(string ns,string name) => Clip(ns.Length>0?ns+"."+name:name,390);
    static void Write(object obj)
    {
        string json=JsonSerializer.Serialize(obj);
        if(checked(outputBytes+=json.Length+1)>62*MiB) throw new InvalidDataException();
        Console.WriteLine(json);
    }
    static void Gap(string reason) => Write(new {kind="gap",reason});
    static string TypeName(MetadataReader m,EntityHandle h)
    {
        if(h.IsNil) return "";
        if(h.Kind==HandleKind.TypeDefinition) {
            var t=m.GetTypeDefinition((TypeDefinitionHandle)h); return Join(m.GetString(t.Namespace),m.GetString(t.Name));
        }
        if(h.Kind==HandleKind.TypeReference) {
            var t=m.GetTypeReference((TypeReferenceHandle)h);return Join(m.GetString(t.Namespace),m.GetString(t.Name));
        }
        return "";
    }
    static int Code(EntityHandle h) => MetadataTokens.GetToken(h);
    static Target Resolve(MetadataReader m,int value)
    {
        var h=MetadataTokens.EntityHandle(value);
        if(h.Kind==HandleKind.MethodSpecification) h=m.GetMethodSpecification((MethodSpecificationHandle)h).Method;
        string type, name; BlobHandle signature; int id=0;
        if(h.Kind==HandleKind.MethodDefinition) {
            var def=m.GetMethodDefinition((MethodDefinitionHandle)h);
            type=TypeName(m,def.GetDeclaringType()); name=m.GetString(def.Name); id=Code(h); signature=def.Signature;
        } else if(h.Kind==HandleKind.MemberReference) {
            var def=m.GetMemberReference((MemberReferenceHandle)h); type=TypeName(m,def.Parent);
            name=m.GetString(def.Name);signature=def.Signature;
        } else return new Target("","",0,0,false);
        var sig=m.GetBlobReader(signature);
        var hdr=sig.ReadSignatureHeader();
        if(hdr.IsGeneric) sig.ReadCompressedInteger();
        int n=sig.ReadCompressedInteger();
        return new Target(type,Clip(name,150),id,n,hdr.IsInstance,sig.ReadSignatureTypeCode()!=SignatureTypeCode.Void);
    }
    static IEnumerable<Instruction> Instructions(byte[] data)
    {
        int i=0;
        while(i<data.Length) {
            int addr=i;
            int code=data[i++]; if(code==254) code=(code<<8)+data[i++];
            var op=Codes[code];
            int len=op.OperandType switch {
                OperandType.InlineNone=>0,
                OperandType.ShortInlineBrTarget or OperandType.ShortInlineI or OperandType.ShortInlineVar=>1,
                OperandType.InlineVar=>2,
                OperandType.InlineI8 or OperandType.InlineR=>8,
                OperandType.InlineSwitch=>checked(4*(1+BitConverter.ToInt32(data,i))),
                _=>4
            };
            if(len<0||len>data.Length-i) throw new BadImageFormatException();
            int arg=len switch {1=>data[i],2=>BitConverter.ToUInt16(data,i),4=>BitConverter.ToInt32(data,i),_=>0};
            yield return new Instruction(addr,op,arg);
            i+=len;
        }
    }

    static Module CopyModule(string input, string folder, ref int remaining)
    {
        if(new FileInfo(input).Length>48*MiB) throw new InvalidDataException();
        byte[] raw=File.ReadAllBytes(input);
        if(raw.AsSpan().StartsWith("XALZ"u8)) {
            int n=BinaryPrimitives.ReadInt32LittleEndian(raw.AsSpan(8,4));
            if(n<64||n>48*MiB||n>remaining || n>raw.Length*200L) throw new InvalidDataException();
            var data=new byte[n];
            if(LZ4Codec.Decode(raw,12,raw.Length-12,data,0,n)!=n) throw new InvalidDataException();
            raw=data;
        }
        remaining-=raw.Length;
        if(remaining<0) throw new InvalidDataException();
        using var pe=new PEReader(new MemoryStream(raw));
        var m=pe.GetMetadataReader();
        var assembly=m.GetAssemblyDefinition();
        string name=m.GetString(assembly.Name);
        if(!FileName.IsMatch(name) || name.EndsWith('.')) throw new InvalidDataException();
        string file=Path.Combine(folder,name+".dll");
        using(var output=File.Open(file,FileMode.CreateNew,FileAccess.Write)) output.Write(raw);
        string[] refs=m.AssemblyReferences.Take(512).Select(h=>Clip(m.GetString(m.GetAssemblyReference(h).Name))).ToArray();
        bool ui=refs.Any(s=>s=="Microsoft.Maui.Controls" || s=="Xamarin.Forms.Core");
        return new Module(file,name,Convert.ToHexString(SHA256.HashData(raw)).ToLowerInvariant(),
            Path.GetFileNameWithoutExtension(input),raw.Length,refs,ui,assembly.Version.ToString());
    }
    static bool Platform(string n) => n is "mscorlib" or "netstandard" or "System" or "Mono.Android" or "Java.Interop" or "AndroidX" ||
        new[]{"Microsoft.","System.","Mono.","Xamarin.","AndroidX.","Google.","Kotlin.","CommunityToolkit.","SkiaSharp","Newtonsoft.","SQLitePCL"}.Any(p=>n.StartsWith(p,StringComparison.Ordinal));

    public static void Main(string[] args)
    {
        var modules=new List<Module>();
        int budget=240*MiB;
        string folder=Directory.CreateDirectory(Path.Combine(args[0],"refs")).FullName;
        foreach(string input in Directory.EnumerateFiles(args[0],"*.block").OrderBy(s=>s,StringComparer.Ordinal).Take(512)) {
            if(budget<=0) {Gap("Managed expansion limit reached."); break;}
            try { modules.Add(CopyModule(input,folder,ref budget)); }
            catch(Exception) {Gap("An assembly could not be decoded or is duplicated.");}
        }
        var names=modules.Select(x=>x.name).ToHashSet(StringComparer.OrdinalIgnoreCase);
        var roots=modules.Where(x=>x.ui&&!Platform(x.name)).OrderByDescending(x=>x.bytes).ToArray();
        var related=roots.SelectMany(x=>x.references).ToHashSet();
        foreach(var mod in modules.OrderByDescending(x=>x.ui&&!Platform(x.name)).ThenByDescending(x=>related.Contains(x.name)).ThenByDescending(x=>x.bytes)) {
            try {
                using var pe=new PEReader(File.OpenRead(mod.file),PEStreamOptions.PrefetchEntireImage);
                var m=pe.GetMetadataReader();
                bool selected=!Platform(mod.name) && (mod.ui || related.Contains(mod.name) || roots.Length==0);
                var missing=mod.references.Where(x=>!names.Contains(x)).ToArray();
                var references=mod.references.Where(names.Contains).ToArray();
                Write(new {kind="module",mod.name,mod.hash,mod.bytes,mod.site,mod.version,mod.ui,selected,missing,references,
                    mvid=m.GetGuid(m.GetModuleDefinition().Mvid),types=m.TypeDefinitions.Count,methods=m.MethodDefinitions.Count});
                if(selected && typeBudget>0 && methodBudget>0) Inspect(mod,pe,m,args[1]=="source");
                else if(selected) Gap("Managed type or method index is partial.");
            } catch(Exception) { Gap("A managed module could not be fully indexed."); }
        }
    }

    static string? Scrub(string source)
    {
        if(source.Length>900000 || sourceBudget<=0) return null;
        source=Literal.Replace(source,x=>x.Value.StartsWith("/")?"":"\"…\"");
        if(source.Contains("\"\"\"") || Sensitive.IsMatch(source)) return null;
        if(source.Length>30000) source=source[..30000];
        sourceBudget-=Encoding.UTF8.GetByteCount(source);
        return sourceBudget>0 ? source : null;
    }
    static string Category(string n,string root)
    {
        if(root is "Microsoft.Maui.Controls.ContentPage" or "Xamarin.Forms.ContentPage" or "Android.App.Activity") return "screen";
        if(root is "Microsoft.Maui.Controls.ContentView" or "Xamarin.Forms.ContentView") return "component";
        if(n.EndsWith("ViewModel") || n.EndsWith("Model")) return "model";
        if(n.EndsWith("Service")) return "service";
        return "type";
    }
    static string Basis(MetadataReader m, TypeDefinition t) {
        var h=t.BaseType; string basis="";
        for(int i=0;i<32 && !h.IsNil;i++) {
            basis=TypeName(m,h);
            if(h.Kind!=HandleKind.TypeDefinition)break;
            h=m.GetTypeDefinition((TypeDefinitionHandle)h).BaseType;
        }
        return basis;
    }

    static readonly HashSet<string> Builtins=new(("Grid StackLayout VerticalStackLayout HorizontalStackLayout ScrollView FlexLayout AbsoluteLayout Label Button Image ImageButton Entry Editor CheckBox Picker RadioButton Switch Slider CollectionView ListView ActivityIndicator Border Frame ContentView WebView ContentPresenter BoxView DatePicker TimePicker SearchBar Stepper CarouselView IndicatorView RefreshView ProgressBar SwipeView").Split(' '));
    static int Local(Instruction i,string prefix) {
        var s=i.op.Name!;
        if(!s.StartsWith(prefix,StringComparison.Ordinal))return -1;
        return s.Length==7 && char.IsDigit(s[^1])?s[^1]-'0':i.arg;
    }
    static void Inspect(Module mod,PEReader pe,MetadataReader m,bool source)
    {
        if(m.TypeDefinitions.Count>60000 || m.MethodDefinitions.Count>150000) { Gap("Large module omitted.");return; }
        CSharpDecompiler? dec=null;
        if(source && sourceBudget>0) {
            try {
                var resolver=new UniversalAssemblyResolver(mod.file,false,".NETCoreApp,Version=v10.0");
                resolver.AddSearchDirectory(Path.GetDirectoryName(mod.file)!);
                dec=new CSharpDecompiler(mod.file,resolver,new DecompilerSettings {ThrowOnAssemblyResolveErrors=false,UseDebugSymbols=false});
            } catch(Exception) {Gap("Managed decompiler unavailable for one assembly.");}
        }
        var rows=m.TypeDefinitions.Select(h=>{
            var t=m.GetTypeDefinition(h);
            var name=TypeName(m,h);
            string basis=Basis(m,t);
            var kind=Category(name,basis);
            return new {name,h,t,basis,kind};
        }).ToArray();
        var custom=new Dictionary<string,int>();
        foreach(var r in rows) {
            if((r.basis.StartsWith("Microsoft.Maui.Controls.") || r.basis.StartsWith("Xamarin.Forms.")) &&
               (r.kind is "screen" or "component" || Builtins.Contains(r.basis.Split('.').Last()) || r.basis.EndsWith(".Layout")))
                custom.TryAdd(r.name,Code(r.h));
        }
        int readable=0, init=0, noRva=0, views=0;
        var navigation=new List<object>();
        var continuations=new List<object>();
        var pageNames=rows.Where(r=>r.kind=="screen").Select(r=>r.name.Split('.').Last()).ToHashSet();
        var resources=ReadCaptions(m,pe);
        foreach(var r in rows.OrderBy(x=>x.kind=="screen"?0:x.kind=="component"?1:x.name.EndsWith("Converter")?2:x.kind=="model"?3:4)) {
            if(typeBudget--<=0 || methodBudget<=0) {Gap("Managed type or method index is partial.");break;}
            var t=r.t;int token=Code(r.h);
            bool view=r.kind is "screen" or "component";
            string? cs=null;
            bool partial=true;
            if(dec!=null && sourceBudget>0 && !r.name.Contains('<') && !Sensitive.IsMatch(r.name) && (view || r.name.EndsWith("Converter") || r.kind is "model" or "service" || rows.Length<350)) {
                try {
                    string text=dec.DecompileAsString(r.h);
                    partial=text.Length>30000 || text.Contains("/*Error") || text.Contains("Invalid IL");
                    cs=Scrub(text);
                }catch(Exception){Gap("Some managed sources could not be decompiled.");}
            }
            object? screen=null;
            var types=new HashSet<string>();
            var enclosing=r.h;
            for(int depth=0;depth<8;depth++){
                var owner=m.GetTypeDefinition(enclosing).GetDeclaringType();
                if(owner.IsNil) break;
                enclosing=owner;
            }
            var getters=view?BindingGetters(m,pe,t):null;
            foreach(var mh in t.GetMethods()) {
                if(methodBudget--<=0){Gap("Managed method index is partial.");break;}
                var def=m.GetMethodDefinition(mh);
                string name=Clip(m.GetString(def.Name),150);
                int method=Code(mh);
                // Match by enclosing type and the compiler-generated state machine.
                // Keep the MoveNext token for the IL call sites. The original
                // method must still resolve uniquely in the declaring type.
                if (name=="MoveNext" && !r.t.GetDeclaringType().IsNil && r.name.StartsWith('<')
                    && continuations.Count<4000 && t.GetInterfaceImplementations().Take(16).Any(h=>
                        TypeName(m,m.GetInterfaceImplementation(h).Interface)=="System.Runtime.CompilerServices.IAsyncStateMachine")) {
                    var state=Regex.Match(r.name,@"^<([\p{L}_][\p{L}\d_]{0,128})>d__\d{1,8}$");
                    if(state.Success) continuations.Add(new {
                        owner=Code(t.GetDeclaringType()),handler=state.Groups[1].Value,method,state=token});
                }
                bool main=name=="InitializeComponent";
                int size=0;
                var calls=new List<(int id,int offset,string op)>();
                object? operation=null;
                string? native=null;
                if((def.Attributes & MethodAttributes.PinvokeImpl)!=0) {
                    var imp=def.GetImport();
                    if(!imp.Module.IsNil) native=Clip(m.GetString(m.GetModuleReference(imp.Module).Name),140);
                }
                if(def.RelativeVirtualAddress==0) noRva++;
                else if((def.ImplAttributes & MethodImplAttributes.CodeTypeMask)==MethodImplAttributes.IL) try {
                    var body=pe.GetMethodBody(def.RelativeVirtualAddress);
                    byte[] data=body.GetILBytes()!;
                    if(data.Length>0) { readable++;size=data.Length;if(main)init++; }
                    if(data.Length is >0 and <300000 && (callBudget>0 || main || view || data.Length<32 || pageNames.Count>0)) {
                        var il=Instructions(data).ToList();
                        if(view && (main || (screen==null && name==".ctor"))) screen=Screen(m,il,data,custom,resources,getters!);
                        if(pageNames.Count>0 && navigation.Count<2000)
                            FindNavigation(m,il,Code(enclosing),method,pageNames,navigation);
                        if(data.Length<=512 && body.ExceptionRegions.Length==0 && !Sensitive.IsMatch(r.name+"."+name))
                            operation=Pure(m,def,il,data);
                        var seen=new HashSet<int>();
                        foreach(var instruction in il) {
                            if(instruction.op.OperandType!=OperandType.InlineMethod)continue;
                            var dest=Resolve(m,instruction.arg);
                            if(dest.type.EndsWith("ViewModel") || dest.type.EndsWith("Converter")) types.Add(dest.type);
                            if(dest.definition>0 && seen.Add(dest.definition) && calls.Count<64 && callBudget>0) {
                                calls.Add((dest.definition,instruction.pos,instruction.op.Name!));callBudget--;
                            }
                        }
                    }
                } catch(Exception) {Gap("Some IL instructions could not be decoded.");}
                var pars=def.GetParameters().Select(h=>m.GetParameter(h)).Where(p=>p.SequenceNumber>0)
                    .Take(16).Select(p=>Clip(m.GetString(p.Name),48));
                Write(new {kind="method",token=method,owner=token,name,size,native,operation,signature=Clip(name+"("+string.Join(", ",pars)+")",300),
                    calls=calls.Select(c=>new {target=c.id,at=c.offset,op=c.op})});
            }
            if(view)views++;
            var props=t.GetProperties().Select(h=>Clip(m.GetString(m.GetPropertyDefinition(h).Name),130)).Take(128);
            var events=t.GetEvents().Select(h=>Clip(m.GetString(m.GetEventDefinition(h).Name),100)).Take(40);
            var attrs=t.GetCustomAttributes().Take(32).Select(h=>Resolve(m,Code(m.GetCustomAttribute(h).Constructor)).type).Where(n=>n.Length>0);
            var interfaces=t.GetInterfaceImplementations().Take(32).Select(h=>TypeName(m,m.GetInterfaceImplementation(h).Interface)).Where(n=>n.Length>0);
            Write(new {kind="type",r.name,token,role=r.kind,r.basis,screen,cs,partial,props,events,attrs,interfaces,refs=types.Take(80),
                isInterface=(t.Attributes & TypeAttributes.Interface)!=0});
        }
        if(callBudget<=0)Gap("Managed call graph is bounded.");
        if(source && sourceBudget<=0)Gap("Managed source preview budget reached.");
        Write(new { kind="summary",readable,noRva,init,views,navigation,continuations,resources=m.ManifestResources.Take(200).Select(h=>Clip(m.GetString(m.GetManifestResource(h).Name))) });
    }
}
