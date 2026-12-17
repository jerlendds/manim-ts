// Adapted from mandelbrot_fractal.wgsl, newton_fractal.wgsl and the
// complex_functions, quad_corners and finalize_color inserts (ManimGL, MIT).
export const fractalWGSL = `
@group(0) @binding(0) var<uniform> u:array<vec4f,39>;
struct Vertex {
 @builtin(position) clip:vec4f,
 @location(0) point:vec3f,
 @location(1) cuts:vec4f,
}
@vertex fn vs(@builtin(vertex_index) index:u32)->Vertex{
 var corners=array<u32,6>(0u,1u,2u,2u,1u,3u);
 let i=corners[index];
 return Vertex(u[i],u[i+4u].xyz,u[i+35u]);
}
fn cm(a:vec2f,b:vec2f)->vec2f{
 return vec2f(a.x*b.x-a.y*b.y,a.x*b.y+a.y*b.x);
}
fn escape_color(p:vec2f)->vec4f{
 let mandel=u[11].y!=0.0;
 var z=select(p,vec2f(0.0),mandel);
 let c=select(u[12].xy,p,mandel);
 for(var n=0;n<i32(u[11].x);n++){
   z=cm(z,z)+c;
   let r=length(z);
   if(r>2.0){
     let escaped=f32(n)+log(2.0)/log(r)+0.5*length(c);
     let t=8.0*clamp((sqrt(escaped)-1.5)/6.5,0.0,1.0);
     let i=min(i32(t),7);
     return vec4f(mix(u[26+i].rgb,u[27+i].rgb,t-f32(i)),u[11].z);
   }
 }
 return vec4f(0.0,0.0,0.0,u[11].z);
}
alias Polynomial=array<vec2f,6>;
fn delta(z:vec2f,coefficients:Polynomial)->vec2f{
 var a=coefficients;
 var power=vec2f(1.0,0.0);
 var f=a[0];
 var d=vec2f(0.0);
 for(var i=1;i<=i32(u[13].x);i++){
   d+=f32(i)*cm(a[i],power);
   power=cm(power,z);
   f+=cm(a[i],power);
 }
 return cm(f,vec2f(d.x,-d.y))/dot(d,d);
}
fn spread(p:vec2f,a:Polynomial,r:f32)->f32{
 let x=vec2f(r,0.0);
 let y=vec2f(0.0,r);
 var samples=array<vec2f,4>(p+x,p-x,p+y,p-y);
 for(var i=0;i<4;i++){
   for(var j=0;j<i32(u[11].x);j++){
     samples[i]-=delta(samples[i],a);
   }
 }
 var result=0.0;
 for(var i=0;i<4;i++){
   result=max(result,distance(samples[i],samples[(i+1)%4]));
 }
 return result;
}
fn basin(p:vec2f)->vec4f{
 var roots:array<vec2f,5>;
 var a:Polynomial;
 for(var i=0;i<5;i++){roots[i]=u[21+i].xy;}
 var seed=p;
 if(u[14].x>0.0){
   let x=roots[0];
   let y=roots[1];
   roots[2]=p;
   a[0]=-cm(cm(x,y),p);
   a[1]=cm(x,y)+cm(x,p)+cm(y,p);
   a[2]=-(x+y+p);
   a[3]=vec2f(1.0,0.0);
   seed=-a[2]/3.0;
 }else{
   for(var i=0;i<6;i++){a[i]=u[15+i].xy;}
 }
 var z=seed;
 var steps=0.0;
 var size=0.0;
 for(var j=0;j<i32(u[11].x);j++){
   steps=f32(j);
   let update=delta(z,a);
   size=length(update);
   if(size<0.001){break;}
   z-=update;
 }
 var closest=1e10;
 var color=vec4f(0.0);
 for(var i=0;i<i32(u[13].x);i++){
   let dist=distance(roots[i],z);
   if(dist<closest){closest=dist;color=u[26+i];}
 }
 let s=u[13].z;
 if(s!=0.0){
   steps-=log(size)/log(0.001);
   color*=1.0+0.01*s*(steps-2.0*s);
 }
 if(u[13].w>0.0&&closest>0.001){color=vec4f(0.0,0.0,0.0,1.0);}
 if(u[13].y>0.0){color*=smoothstep(0.0,0.1,spread(seed,a,u[13].y));}
 return color;
}
@fragment fn fs(v:Vertex)->@location(0) vec4f{
 if(any(v.cuts<vec4f(0.))){discard;}
 let p=v.point;
 var color:vec4f;
 if(u[11].w==0.0){color=escape_color(p.xy);}else{color=basin(p.xy);}
 let shade=u[8].xyz;
 if(all(shade==vec3f(0.0))){return color;}
 let l=normalize(u[10].xyz-p);
 let eye=normalize(u[9].xyz-p);
 let diff=1.0-dot(reflect(-l,vec3f(0.0,0.0,1.0)),eye);
 let bright=max(l.z,0.0)*shade.x+shade.y*exp(-3.0*diff*diff);
 let lit=mix(color.rgb,vec3f(1.0),bright);
 return vec4f(mix(lit,vec3f(0.0),max(-l.z,0.0)*shade.z),color.a);
}`;

export const fractalVertex = `#version 300 es
precision highp float;
uniform vec4 u[39];
out vec3 point;
out vec4 cuts;
void main(){
 const int corners[6]=int[6](0,1,2,2,1,3);
 int i=corners[gl_VertexID];
 vec4 clip=u[i];
 gl_Position=vec4(clip.xy,2.*clip.z-clip.w,clip.w);
 point=u[i+4].xyz; cuts=u[i+35];
}`;

export const fractalFragment = `#version 300 es
precision highp float;
precision highp int;
uniform vec4 u[39];
in vec3 point;
in vec4 cuts;
out vec4 outColor;
vec2 cm(vec2 a,vec2 b){return vec2(a.x*b.x-a.y*b.y,a.x*b.y+a.y*b.x);}
vec4 escapeColor(vec2 p){
 bool mandel=u[11].y!=0.;
 vec2 z=mandel?vec2(0.):p;
 vec2 c=mandel?p:u[12].xy;
 for(int n=0;n<int(u[11].x);n++){
   z=cm(z,z)+c;
   float r=length(z);
   if(r>2.){
     float escaped=float(n)+log(2.)/log(r)+.5*length(c);
     float t=8.*clamp((sqrt(escaped)-1.5)/6.5,0.,1.);
     int i=min(int(t),7);
     return vec4(mix(u[26+i].rgb,u[27+i].rgb,t-float(i)),u[11].z);
   }
 }
 return vec4(0.,0.,0.,u[11].z);
}
vec2 delta(vec2 z,vec2 a[6]){
 vec2 power=vec2(1.,0.),f=a[0],d=vec2(0.);
 for(int i=1;i<=int(u[13].x);i++){
   d+=float(i)*cm(a[i],power);
   power=cm(power,z);
   f+=cm(a[i],power);
 }
 return cm(f,vec2(d.x,-d.y))/dot(d,d);
}
float spread(vec2 p,vec2 a[6],float r){
 vec2 x=vec2(r,0.),y=vec2(0.,r);
 vec2 samples[4]=vec2[4](p+x,p-x,p+y,p-y);
 for(int i=0;i<4;i++){
   for(int j=0;j<int(u[11].x);j++)samples[i]-=delta(samples[i],a);
 }
 float result=0.;
 for(int i=0;i<4;i++)result=max(result,distance(samples[i],samples[(i+1)%4]));
 return result;
}
vec4 basin(vec2 p){
 vec2 roots[5],a[6];
 for(int i=0;i<5;i++)roots[i]=u[21+i].xy;
 vec2 seed=p;
 if(u[14].x>0.){
   vec2 x=roots[0],y=roots[1];
   roots[2]=p;
   a[0]=-cm(cm(x,y),p);
   a[1]=cm(x,y)+cm(x,p)+cm(y,p);
   a[2]=-(x+y+p);
   a[3]=vec2(1.,0.);
   a[4]=a[5]=vec2(0.);
   seed=-a[2]/3.;
 }else{
   for(int i=0;i<6;i++)a[i]=u[15+i].xy;
 }
 vec2 z=seed;
 float steps=0.,size=0.;
 for(int j=0;j<int(u[11].x);j++){
   steps=float(j);
   vec2 update=delta(z,a);
   size=length(update);
   if(size<.001)break;
   z-=update;
 }
 float closest=1e10;
 vec4 color=vec4(0.);
 for(int i=0;i<int(u[13].x);i++){
   float dist=distance(roots[i],z);
   if(dist<closest){closest=dist;color=u[26+i];}
 }
 float s=u[13].z;
 if(s!=0.){
   steps-=log(size)/log(.001);
   color*=1.+.01*s*(steps-2.*s);
 }
 if(u[13].w>0.&&closest>.001)color=vec4(0.,0.,0.,1.);
 if(u[13].y>0.)color*=smoothstep(0.,.1,spread(seed,a,u[13].y));
 return color;
}
void main(){
 if(any(lessThan(cuts,vec4(0.))))discard;
 vec4 color;
 if(u[11].w==0.)color=escapeColor(point.xy);else color=basin(point.xy);
 vec3 shade=u[8].xyz;
 if(any(notEqual(shade,vec3(0.)))){
   vec3 l=normalize(u[10].xyz-point),eye=normalize(u[9].xyz-point);
   float diff=1.-dot(reflect(-l,vec3(0.,0.,1.)),eye);
   float bright=max(l.z,0.)*shade.x+shade.y*exp(-3.*diff*diff);
   color.rgb=mix(mix(color.rgb,vec3(1.),bright),vec3(0.),max(-l.z,0.)*shade.z);
 }
 outColor=color;
}`;
