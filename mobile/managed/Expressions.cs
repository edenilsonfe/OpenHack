// Project a small set of complete numeric paths. There is no IL interpreter
// here. Every consumed instruction is checked, including the return and the
// signatures of external arithmetic calls.
using System.Reflection.Emit;
using System.Reflection.Metadata;
using System.Reflection.Metadata.Ecma335;

static partial class Program
{
    static bool FrameworkType(MetadataReader m, EntityHandle h, string name) {
        if (h.Kind!=HandleKind.TypeReference || TypeName(m,h)!=name) return false;
        var scope=m.GetTypeReference((TypeReferenceHandle)h).ResolutionScope;
        if (scope.Kind!=HandleKind.AssemblyReference) return false;
        return m.GetString(m.GetAssemblyReference((AssemblyReferenceHandle)scope).Name)
            is "mscorlib" or "netstandard" or "System.Runtime" or "System.Private.CoreLib";
    }

    static bool MathCall(MetadataReader m,Instruction i,string name,int arity) {
        if(i.op!=OpCodes.Call) return false;
        var h=MetadataTokens.EntityHandle(i.arg);
        if(h.Kind!=HandleKind.MemberReference) return false;
        var fn=m.GetMemberReference((MemberReferenceHandle)h);
        if(m.GetString(fn.Name)!=name || !FrameworkType(m,fn.Parent,"System.Math")) return false;
        var sig=m.GetBlobBytes(fn.Signature);
        return sig.Length==arity+3 && sig[0]==0 && sig[1]==arity && sig.Skip(2).All(n=>n==13);
    }

    // x is always a finite, boxed Double here. A multi-type value converter
    // may have other branches. Only the proven double branch is projected.
    static int BoxedArgument(MetadataReader m,List<Instruction> il,int i) {
        for(int tests=0;tests<12 && i+4<il.Count;tests++) {
            if(il[i].op!=OpCodes.Ldarg_1) return -1;
            var kind=il[i+1];
            if(kind.op==OpCodes.Unbox_Any && FrameworkType(m,MetadataTokens.EntityHandle(kind.arg),"System.Double")) {
                i+=2;
                if(i+1<il.Count && il[i].op.Name!.StartsWith("stloc") && il[i+1].op.Name!.StartsWith("ldloc")
                    && !il[i+1].op.Name!.StartsWith("ldloca") && Local(il[i],"stloc")==Local(il[i+1],"ldloc")) i+=2;
                return i;
            }
            var jump=il[i+2];
            if(kind.op!=OpCodes.Isinst || (jump.op!=OpCodes.Brfalse && jump.op!=OpCodes.Brfalse_S))return -1;
            var type=MetadataTokens.EntityHandle(kind.arg);
            if(FrameworkType(m,type,"System.Double")) {
                i+=3;
                continue;
            }
            if(!new[]{"System.Int32","System.Int64","System.Single","System.Decimal","System.String"}
                .Any(n=>FrameworkType(m,type,n))) return -1;
            int pos=jump.op==OpCodes.Brfalse ? jump.pos+5+jump.arg : jump.pos+2+(sbyte)jump.arg;
            if(pos<=jump.pos) return -1;
            i=il.FindIndex(i+3,x=>x.pos==pos);
            if(i<0) return -1;
        }
        return -1;
    }

    static object? Pure(MetadataReader m,MethodDefinition def,List<Instruction> il,byte[] bytes) {
        if(il.Count<3 || il.Count>140) return null;
        var sig=m.GetBlobBytes(def.Signature);
        bool instance=sig.Length>0 && sig[0]==0x20;
        bool boxed=instance && sig.Length>=4 && sig[1] is 1 or 4 && sig[2]==28 && sig[3]==28 &&
            m.GetString(def.Name)=="Convert";
        int i;
        if(boxed) {
            i=BoxedArgument(m,il,0);
            if(i<0) return null;
        } else {
            if(!sig.SequenceEqual(new byte[]{instance?(byte)32:(byte)0,1,13,13})
                || il[0].op!=(instance?OpCodes.Ldarg_1:OpCodes.Ldarg_0)) return null;
            i=1;
        }
        if(i>=il.Count) return null;
        object result;
        if(MathCall(m,il[i],"Abs",1)) {
            result=new {kind="absolute"};
            i++;
        } else if(i+2<il.Count && il[i].op==OpCodes.Ldc_R8 && il[i+1].op==OpCodes.Ldc_R8 &&
            MathCall(m,il[i+2],"Clamp",3)) {
            var min=BitConverter.ToDouble(bytes,il[i].pos+1);
            var max=BitConverter.ToDouble(bytes,il[i+1].pos+1);
            if(!(min>=-1e9 && min<=max && max<=1e9))return null;
            result=new {kind="clamp",min,max};
            i+=3;
        } else {
            int first=i;
            double scale=1,offset=0;
            while(i+1<il.Count && il[i].op==OpCodes.Ldc_R8) {
                double n=BitConverter.ToDouble(bytes,il[i].pos+1);
                if(!double.IsFinite(n) || Math.Abs(n)>1e8) return null;
                i+=2;
                if(il[i-1].op==OpCodes.Mul && i==first+2) scale=n;
                else if(il[i-1].op==OpCodes.Add || il[i-1].op==OpCodes.Sub) {
                    offset=il[i-1].op==OpCodes.Add?n:-n;
                    break;
                } else return null;
            }
            if(i==first) return null;
            result=new {kind="affine",scale,offset};
        }
        if(boxed) {
            if(i>=il.Count || il[i].op!=OpCodes.Box ||
                !FrameworkType(m,MetadataTokens.EntityHandle(il[i].arg),"System.Double")) return null;
            i++;
        }
        return i<il.Count && il[i].op==OpCodes.Ret && (boxed || i+1==il.Count) ? result : null;
    }
}
