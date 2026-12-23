// A bounded data-flow reader for the straight-line object construction emitted
// by XAML compilers. A symbol describes a value, never a live CLR object.
using System.Reflection.Emit;
using System.Reflection.Metadata;
using System.Reflection.Metadata.Ecma335;
using System.Reflection.PortableExecutable;
using System.Resources;
using System.Text;
using System.Text.RegularExpressions;

static partial class Program
{
    static bool Label(string? s) => s!=null && s.Length is >0 and <=120 && !Sensitive.IsMatch(s) &&
        Regex.IsMatch(s,@"^[\p{L}\d _#][\p{L}\d .,_()+%:!?º°/'#\-]*$") &&
        !Regex.IsMatch(s,@"[a-zA-Z0-9]{24}|[\d]{8}|://");
    static string? Caption(MetadataReader m,Instruction i) {
        string s=m.GetUserString(MetadataTokens.UserStringHandle(i.arg&0x00ffffff));
        return Label(s)?s:null;
    }

    // Only the string tag is read. Never request Value or deserialize objects
    // from a .resources stream. Ambiguous satellite keys stay unresolved.
    static Dictionary<string,string?> ReadCaptions(MetadataReader m,PEReader pe) {
        var labels=new Dictionary<string,string?>(StringComparer.Ordinal);
        var dir=pe.PEHeaders.CorHeader?.ResourcesDirectory;
        if(!dir.HasValue || dir.Value.Size<=0) return labels;
        int budget=4*MiB;
        foreach(var handle in m.ManifestResources.Take(128)) {
            var res=m.GetManifestResource(handle);
            if(!res.Implementation.IsNil || !m.GetString(res.Name).EndsWith(".resources",StringComparison.Ordinal)
                || res.Offset<0 || res.Offset+4>dir.Value.Size)continue;
            try {
                var section=pe.GetSectionData(checked(dir.Value.RelativeVirtualAddress+(int)res.Offset));
                var reader=section.GetReader();
                int size=reader.ReadInt32();
                if(size<=0 || size>reader.RemainingBytes || size>budget || size+4+res.Offset>dir.Value.Size)continue;
                budget-=size;
                using var buffer=new MemoryStream(reader.ReadBytes(size),false);
                using var rr=new ResourceReader(buffer);
                var keys=rr.GetEnumerator();
                for(int i=0;i<8000 && labels.Count<5000 && keys.MoveNext();i++){
                    if(keys.Key is not string key || !Label(key))continue;
                    rr.GetResourceData(key,out string type,out byte[] binary);
                    if(type!="ResourceTypeCode.String" || binary.Length>500)continue;
                    using var data=new BinaryReader(new MemoryStream(binary,false),Encoding.UTF8);
                    string value=data.ReadString();
                    if(Label(value) && !labels.TryAdd(key,value) && labels[key]!=value)labels[key]=null;
                }
            } catch(Exception) { Gap("Some managed string resources were unreadable."); }
        }
        return labels;
    }

    static readonly Regex NamedTransition=new(
        @"^(?:GoTo|NavigateTo|Open|Show|Push)(?<name>[A-Za-z_][A-Za-z_0-9]{0,112}?(?:Page|Screen|View))(?:Async)?$",
        RegexOptions.CultureInvariant);
    static void FindNavigation(MetadataReader m,List<Instruction> il,int owner,int method,
        HashSet<string> pages,List<object> navigation) {
        string? candidate=null;
        int pos=-1;
        foreach(var i in il) {
            if(navigation.Count>=2000)break;
            if(i.op.FlowControl is FlowControl.Branch or FlowControl.Cond_Branch or FlowControl.Return) candidate=null;
            if(i.op==OpCodes.Ldstr) {
                var s=Caption(m,i)?.Split('/').LastOrDefault();
                if(s!=null && pages.Contains(s)){candidate=s;pos=i.pos;}
                continue;
            }
            if(i.op!=OpCodes.Newobj && i.op!=OpCodes.Call && i.op!=OpCodes.Callvirt) continue;
            var target=Resolve(m,i.arg);
            string type=target.type.Split('.').Last();
            if(i.op==OpCodes.Newobj && pages.Contains(type)){candidate=type;pos=i.pos;continue;}
            var name=NamedTransition.Match(target.name);
            string? page=name.Success?name.Groups["name"].Value:
                (target.name is "GoToAsync" or "PushAsync" or "PushModalAsync" or "NavigateTo" or "NavigateToAsync" &&
                 i.pos-pos<60)?candidate:null;
            if(page!=null && pages.Contains(page)) {
                navigation.Add(new {owner,method,page,at=i.pos,via=target.name});
                candidate=null;
            }
        }
    }

    sealed class Symbol {
        public int index=-1;
        public string? literal, property, binding, resource, handler, type;
        public double? number;
    }
    static string? Field(MetadataReader reader,int token) {
        var handle=MetadataTokens.EntityHandle(token);
        return handle.Kind switch {
            HandleKind.MemberReference => Clip(reader.GetString(reader.GetMemberReference((MemberReferenceHandle)handle).Name),140),
            HandleKind.FieldDefinition => Clip(reader.GetString(reader.GetFieldDefinition((FieldDefinitionHandle)handle).Name),140),
            _=>null,
        };
    }
    // Compiled XAML can supply a getter delegate instead of the path string.
    // Accept one unique property read by the exact referenced helper only.
    static Dictionary<int,string> BindingGetters(MetadataReader m,PEReader pe,TypeDefinition t) {
        var paths=new Dictionary<int,string>();
        foreach(var h in t.GetMethods().Take(3000)) {
            var def=m.GetMethodDefinition(h);
            if(def.RelativeVirtualAddress==0 || !m.GetString(def.Name).Contains("typedBinding",StringComparison.OrdinalIgnoreCase))
                continue;
            try {
                var body=pe.GetMethodBody(def.RelativeVirtualAddress);
                if(body.Size>512) continue;
                var reads=Instructions(body.GetILBytes()!).Where(i=>i.op==OpCodes.Callvirt||i.op==OpCodes.Call)
                    .Select(i=>Resolve(m,i.arg)).Where(f=>f.name.StartsWith("get_") && f.instance && f.parameterCount==0)
                    .Select(f=>f.name[4..]).Distinct().Take(2).ToArray();
                if(reads.Length==1 && Label(reads[0])) paths[Code(h)]=reads[0];
            } catch(BadImageFormatException) { Gap("One typed binding could not be inspected."); }
        }
        return paths;
    }
    static object Screen(MetadataReader m,List<Instruction> il,byte[] data,Dictionary<string,int> custom,
        Dictionary<string,string?> resources,Dictionary<int,string> getters) {
        int bindings=0;
        var widgets=new List<Dictionary<string,object>>();
        var stack=new Stack<Symbol>();
        var slots=new Dictionary<int,Symbol>();
        var fields=new Dictionary<int,Symbol>();
        var refs=new HashSet<string>();
        Symbol Pop()=>stack.TryPop(out Symbol? v)?v:new Symbol();
        var unknown=new Symbol();
        var root=new Symbol{type="this"};
        // Clear stack state on control-flow merges. A property that cannot be
        // traced to one receiver is not assigned to a neighboring widget.
        var targets=new HashSet<int>();
        foreach(var i in il) {
            if(i.op.OperandType==OperandType.InlineBrTarget)targets.Add(i.pos+i.op.Size+4+i.arg);
            if(i.op.OperandType==OperandType.ShortInlineBrTarget)targets.Add(i.pos+i.op.Size+1+(sbyte)i.arg);
        }
        foreach(var inst in il) {
            if(stack.Count>256 || targets.Contains(inst.pos))stack.Clear();
            string op=inst.op.Name!;
            if(op=="nop" || op=="box" || op=="castclass" || op=="constrained." || op.StartsWith("conv."))continue;
            if(inst.op.FlowControl is FlowControl.Branch or FlowControl.Cond_Branch or FlowControl.Return or FlowControl.Throw){
                stack.Clear();continue;
            }
            if(op.StartsWith("stloc")) { slots[Local(inst,"stloc")]=Pop();continue; }
            if(op.StartsWith("ldloc") && !op.StartsWith("ldloca")) {
                stack.Push(slots.GetValueOrDefault(Local(inst,"ldloc"))??new Symbol());continue;
            }
            if(op=="ldarg.0"){ stack.Push(root);continue; }
            if(op=="dup"){var s=Pop();stack.Push(s);stack.Push(s);continue;}
            if(op=="ldstr"){stack.Push(new Symbol{literal=Caption(m,inst)});continue;}
            if(op=="ldc.r8" || op=="ldc.r4") {
                stack.Push(new Symbol{number=op=="ldc.r8"?BitConverter.ToDouble(data,inst.pos+1):BitConverter.ToSingle(data,inst.pos+1)});continue;
            }
            if(op.StartsWith("ldc.i4")) {
                stack.Push(new Symbol{number=op=="ldc.i4.s"?(sbyte)inst.arg:op=="ldc.i4"?inst.arg:op=="ldc.i4.m1"?-1:op[^1]-'0'});continue;
            }
            if(op=="ldsfld"){stack.Push(new Symbol{property=Field(m,inst.arg)});continue;}
            if(op=="ldfld") {
                var source=Pop();
                stack.Push(source==root?fields.GetValueOrDefault(inst.arg)??new Symbol():new Symbol());continue;
            }
            if(op=="stfld") {
                var value=Pop();
                if(Pop()==root)fields[inst.arg]=value;
                continue;
            }
            if(op is "ldftn" or "ldvirtftn") {
                if(op=="ldvirtftn") Pop();
                var method=Resolve(m,inst.arg);
                stack.Push(new Symbol{handler=method.name,binding=getters.GetValueOrDefault(method.definition)});continue;
            }
            if(op=="ldtoken") {
                string key=TypeName(m,MetadataTokens.EntityHandle(inst.arg));
                if(key.EndsWith("ViewModel"))refs.Add(key);
                stack.Push(new Symbol{type=key});continue;
            }
            if(op is not ("call" or "callvirt" or "newobj")) {
                string pop=inst.op.StackBehaviourPop.ToString(), push=inst.op.StackBehaviourPush.ToString();
                if(pop=="Varpop" || push=="Varpush")stack.Clear();
                else {
                    if(pop!="Pop0")for(int n=0;n<pop.Split('_').Length;n++)Pop();
                    if(push!="Push0")stack.Push(new Symbol());
                }
                continue;
            }
            var fn=Resolve(m,inst.arg);
            if(fn.parameterCount is <0 or >128){ stack.Clear();continue; }
            var args=new Symbol[fn.parameterCount];
            for(int j=args.Length-1;j>=0;j--)args[j]=Pop();
            var receiver=op!="newobj" && fn.instance?Pop():new Symbol();
            var first=args.FirstOrDefault()??unknown;
            var last=args.LastOrDefault()??unknown;
            string type=fn.type, shortName=type.Split('.').Last();
            bool system=type.StartsWith("Microsoft.Maui.Controls.")||type.StartsWith("Xamarin.Forms.");
            string site="IL_"+inst.pos.ToString("x4");
            if(type.EndsWith("ViewModel") || type.EndsWith("Converter"))refs.Add(type);
            if(op=="newobj") {
                var value=new Symbol{type=shortName};
                if(((system && Builtins.Contains(shortName)) || custom.ContainsKey(type)) && widgets.Count<512) {
                    var w=new Dictionary<string,object>{{"name",shortName},{"site",site}};
                    if(custom.TryGetValue(type,out int token))w["refToken"]=token;
                    if(shortName is "HorizontalStackLayout")w["direction"]="row";
                    value.index=widgets.Count;
                    widgets.Add(w);
                }
                if(shortName=="Binding")value.binding=first.literal;
                if(last.handler!=null) {
                    value.handler=last.handler;
                    value.binding??=last.binding;
                } else if(first.handler!=null && first.binding!=null) {
                    value.binding=first.binding;
                }
                stack.Push(value);continue;
            }
            if(fn.name=="set_Path")receiver.binding=first.literal;
            if(fn.name=="set_TypedBinding")receiver.binding??=first.binding;
            if(fn.name is "set_Member" or "set_Key")receiver.resource=first.literal;
            string? property=fn.name=="SetValue" ? first.property?.Replace("Property","") :
                fn.name.StartsWith("set_")?fn.name[4..]:null;
            bool bind=fn.name=="SetBinding" && system;
            if(bind)bindings++;
            if(receiver.index>=0) {
                var widget=widgets[receiver.index];
                if(property is "Text" or "Title" or "Placeholder") {
                    if(Label(last.literal))widget["text"]=last.literal!;
                    else if(Label(last.resource))widget["resource"]=last.resource!;
                }
                if(property is "Source" && Label(last.literal??last.resource)) widget["resource"]=(last.literal??last.resource)!;
                if(property=="FontSize" && last.number is >=6 and <=80)widget["size"]=last.number.Value;
                if(property=="Orientation" && last.number is 0 or 1)widget["direction"]=last.number==1?"row":"column";
                if(property=="TextColor" && last.literal!=null && Regex.IsMatch(last.literal,"^#[0-9A-Fa-f]{6}$"))widget["color"]=last.literal;
                if((property is "Content" or "View" or "Child" || fn.name=="Add") && last.index>=0 && last.index!=receiver.index)
                    widgets[last.index]["parent"]=receiver.index;
                if(bind) {
                    string field=first.property?.Replace("Property","")??"";
                    var path=last.binding??last.literal;
                    if(!widget.ContainsKey("bindings")) widget["bindings"]=new List<string>();
                    var paths=(List<string>)widget["bindings"];
                    var label=Clip(field+" · "+(Label(path)?path:"SetBinding @ "+site),150);
                    if(paths.Count<32) paths.Add(label);
                    if(!widget.ContainsKey("binding") || Label(path) &&
                        (field is "Text" or "Command" or "ItemsSource" or "Source" ||
                        ((string)widget["binding"]).Contains("SetBinding @"))) widget["binding"]=label;
                    if(field=="Command" && Label(path))widget["event"]=path!;
                }
                if(fn.name.StartsWith("add_") && fn.name.Length>4)
                    widget["event"]=Clip(fn.name[4..]+(Label(last.handler)?" · "+last.handler:""),150);
            }
            if(!fn.returns)continue;
            var result=new Symbol();
            if(fn.name is "get_Children" or "get_Content" or "get_GestureRecognizers" or "ProvideValue" or "get_TypedBinding")result=receiver;
            else if(fn.name is "op_Implicit" or "FromFile" or "FromArgb" or "FromHex")result=first;
            else if(fn.name.StartsWith("get_") && !fn.instance && resources.TryGetValue(fn.name[4..],out string? label))result.literal=label;
            else if(fn.name=="ToString" && receiver.literal!=null)result.literal=receiver.literal;
            stack.Push(result);
        }
        return new {widgets,bindings,refs=refs.Take(100)};
    }
}
